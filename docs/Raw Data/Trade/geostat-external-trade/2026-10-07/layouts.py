"""The reviewed table layouts brought up to the workbooks on disk, so a new edition needs no code or layout edit.

source-layouts.json is the reviewed reading of every table: which rows are series, their identities, and which columns
are annual years. refresh_layouts re-reads each table from the current workbook and returns the layouts it implies:

- Sheets keep their names, or the one sheet whose name differs only in its last year ("1995-2025-years" ->
  "1995-2026-years").
- Year columns are the header-row cells that hold a year alone ("2025", "2026*"); quarter headings ("2026* Q III") are
  not years. Reviewed years must stay in their columns. A year after the last reviewed one is added when it is a whole
  year: a plain year always; a starred (preliminary) year only when the same file shows all of its months or quarters
  (the table's own monthly rows, four quarter headings in the header row, or January-December in the companion
  "-months" sheet). A starred year without that evidence is a part year and is not read; a starred year the file cannot
  place either way stops the run. A starred year read is listed in the table's "preliminary_years".
- Reviewed rows are found again by their label and code cells, in order; Geostat may insert rows, and may reorder the
  rows of a section (a row is then found again in its own section). A reviewed row that is no longer there (removed,
  or its label or code changed) stops the run with its name, unless approved-removals.csv lists it for the edition
  on disk (its source URL): a person's recorded decision to follow the publisher. An inserted row with annual figures
  takes its identity from the neighbouring coded row of the same section (same dimensions, its own code and label);
  an inserted row without a code whose label is one of the family's reviewed residuals ("Other countries") becomes a
  residual of that section; any other row stops the run for review. Inserted rows without annual figures are excluded.
- Header cells right of the last reviewed year are re-read; the others must be unchanged, except that a title's
  closing year may move forward ("in 1995-2026" -> "in 1995-2027") and its spacing may change, and a text cell may
  change its number format.
"""
from collections import Counter
import csv
import difflib
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
from archive import Cell, read_stored_sheet, sheet_names

YEAR = re.compile(r'^\s*(\d{4})(\*?)\s*$')
MONTHS = ('January','February','March','April','May','June','July','August','September','October','November','December')
QUARTERS = ('I','II','III','IV')
TABLE_KEYS = ('flow','source_id','source_sheet','sheet_index','source_block','source_unit','year_columns','preliminary_years','rows','excluded_rows','header_cells','family')
NO_DATA = 'No annual data or published identity; header, note, separator or blank source row.'
EMPTY = Cell(None,'','n','General')
APPROVED_REMOVALS = 'approved-removals.csv'
PARTNER_KEYS = ('product_code','product_label_en','partner_code','partner_label_en')

def section(row: dict) -> dict:
    """A row's dimensions without its own product or partner identity: the section of the table it belongs to."""
    return {k:v for k,v in row['dimensions'].items() if k not in PARTNER_KEYS}

def row_label(row: dict) -> str:
    return ' | '.join(c['value'] for c in row['label_cells'])

def removal_key(source_id: str,row: dict) -> tuple:
    return (source_id,row['item_id'],row['dimensions'].get('service_id',''),row_label(row))

def approved_removals(sources: dict,package_root: Path) -> set[tuple]:
    """The reviewed rows a person approved removing, for the editions on disk only: an approval names the source URL of
    the edition it was given for, so it does not carry over to a later edition."""
    path = package_root/APPROVED_REMOVALS
    if not path.exists(): return set()
    with path.open(encoding='utf-8-sig',newline='') as stream: rows = list(csv.DictReader(stream))
    return {(r['source_id'],r['item_id'],r['service_id'],r['label']) for r in rows
            if r['source_id'] in sources and sources[r['source_id']].get('resolved_file_url')==r['edition_url']}

def column_number(letters: str) -> int:
    number = 0
    for character in letters: number = number*26+ord(character)-64
    return number

def column_letters(number: int) -> str:
    letters = ''
    while number:
        number, remainder = divmod(number-1,26)
        letters = chr(65+remainder)+letters
    return letters

def split(coordinate: str) -> tuple[str,int]:
    column, row = re.fullmatch(r'([A-Z]+)(\d+)',coordinate).groups()
    return column, int(row)

def text(cell: Cell) -> str:
    return '' if cell.value is None else str(cell.value)

def comparable(value: str) -> str:
    """Text as compared for identity: numbers to ten decimals (stored binary noise such as 1.1000000000000001 is 1.1)."""
    try: number = Decimal(value.strip())
    except (InvalidOperation, ValueError): return value
    return str(number.quantize(Decimal('1e-10')).normalize()) if number.is_finite() else value

def display(cell: Cell) -> str:
    return format(cell.value.quantize(Decimal('1e-10')).normalize(),'f') if isinstance(cell.value,Decimal) else text(cell)

def snapshot(coordinate: str,cell: Cell,code: bool=False) -> dict:
    entry = {'cell':coordinate,'value':display(cell) if code else text(cell),'format':cell.number_format}
    if code and isinstance(cell.value,Decimal): entry['stored_value'] = text(cell)
    return entry

def find_sheet(path: Path,reviewed: str) -> tuple[str,int]:
    names = sheet_names(path)
    if reviewed in names: return reviewed, names.index(reviewed)+1
    years = list(re.finditer(r'\d{4}',reviewed))
    if years:
        last = years[-1]
        pattern = re.compile(re.escape(reviewed[:last.start()])+r'(\d{4})'+re.escape(reviewed[last.end():])+'$')
        matches = [n for n in names if (m := pattern.match(n)) and int(m.group(1))>=int(last.group())]
        if len(matches)==1: return matches[0], names.index(matches[0])+1
    raise ValueError(f'source_layout: sheet {reviewed!r} is not in {path.name} (sheets: {names}); review the new layout')

def header_years(cells: dict[str,Cell],header_row: int) -> dict[int,tuple[str,bool]]:
    found = {}
    for coordinate, cell in cells.items():
        column, row = split(coordinate)
        if row!=header_row: continue
        match = YEAR.match(text(cell))
        if match and (isinstance(cell.value,Decimal) or isinstance(cell.value,str)):
            year = int(match.group(1))
            if year in found: raise ValueError(f'source_layout: year {year} heads two columns in row {header_row}')
            found[year] = (column,bool(match.group(2)))
    return found

def whole_year(table: dict,cells: dict[str,Cell],header_row: int,year: int,column: str,path: Path,sheet: str) -> bool:
    """Whether a starred year column is a preliminary whole year (True) or a part year (False), from the file itself."""
    monthly = [e['row_index'] for e in table['excluded_rows'] if 'sub-annual' in e['reason']]
    if monthly:
        values = [cells.get(f'{column}{row}',EMPTY).value for row in monthly]
        return all(isinstance(v,Decimal) for v in values)
    quarters = set()
    for coordinate, cell in cells.items():
        if split(coordinate)[1]==header_row:
            match = re.fullmatch(r'\s*(\d{4})\*?\s*Q\s*(I{1,3}|IV)\s*',text(cell))
            if match and int(match.group(1))==year: quarters.add(match.group(2))
    if quarters: return quarters==set(QUARTERS)
    companion = sheet.replace('years','months')
    if companion!=sheet and companion in sheet_names(path):
        months_cells = read_stored_sheet(path,companion)
        for coordinate, cell in months_cells.items():
            match = YEAR.match(text(cell))
            if not match or int(match.group(1))!=year: continue
            start, row = split(coordinate)
            labels = []
            for offset in range(0,16):
                label = text(months_cells.get(f'{column_letters(column_number(start)+offset)}{row+1}',EMPTY)).strip()
                if offset and YEAR.match(text(months_cells.get(f'{column_letters(column_number(start)+offset)}{row}',EMPTY))): break
                labels.append(label)
            return all(month in labels for month in MONTHS)
    raise ValueError(f'source_layout: cannot tell part year from preliminary whole year {year}* in {path.name}:{sheet} (no monthly rows, quarter headings or months sheet); review it')

def title_matches(reviewed: str,current: str) -> bool:
    if reviewed==current or ' '.join(reviewed.split())==' '.join(current.split()): return True
    ends = re.compile(r'(\d{4})(\D*)$')
    old, new = ends.search(reviewed), ends.search(current)
    return bool(old and new and reviewed[:old.start()]==current[:new.start()] and old.group(2)==new.group(2) and int(new.group(1))>=int(old.group(1)))

def same_cell(expected: dict,cell: Cell) -> bool:
    return comparable(expected.get('stored_value',expected['value']))==comparable(text(cell)) and expected['format']==cell.number_format

def header_row_of(table: dict) -> int:
    first_year = min(table['year_columns'],key=int)
    first_column = table['year_columns'][first_year]
    return next(split(h['cell'])[1] for h in table['header_cells'] if split(h['cell'])[0]==first_column and YEAR.match(h['value']) and int(YEAR.match(h['value']).group(1))==int(first_year))

def refresh_table(table: dict,cells: dict[str,Cell],path: Path,sheet: str,sheet_index: int,others: set[int],alignment: tuple,residuals: set[str]=frozenset()) -> dict:
    where = f'{table["source_id"]}:{sheet}'
    header_row = header_row_of(table)
    found = header_years(cells,header_row)
    reviewed_years = {int(y):c for y,c in table['year_columns'].items()}
    for year, column in reviewed_years.items():
        if found.get(year,(None,))[0]!=column:
            raise ValueError(f'source_layout: {where} year {year} is no longer in column {column} of row {header_row}; review the new layout')
    last_reviewed = max(reviewed_years)
    year_columns = dict(reviewed_years); preliminary = []
    for year in sorted(y for y in found if y>last_reviewed):
        column, starred = found[year]
        if starred and not whole_year(table,cells,header_row,year,column,path,sheet): continue
        if year!=max(year_columns)+1: raise ValueError(f'source_layout: {where} year {year} follows {max(year_columns)} with a gap; review it')
        year_columns[year] = column
    preliminary = [str(y) for y in sorted(year_columns) if found[y][1]]
    boundary = column_number(reviewed_years[last_reviewed])
    header_cells = []
    for expected in table['header_cells']:
        column, row = split(expected['cell'])
        if row==header_row and column_number(column)>boundary: continue
        cell = cells.get(expected['cell'],EMPTY)
        if row<header_row and isinstance(cell.value,str) and title_matches(expected['value'],cell.value) and expected['format']==cell.number_format:
            header_cells.append(dict(expected,value=cell.value)); continue
        heading = YEAR.match(str(expected['value'])) if row==header_row else None
        if heading and heading.group(2) and found.get(int(heading.group(1)))==(column,False):
            # Geostat dropped the star of a preliminary year: the same year in the same column, now unstarred.
            header_cells.append(snapshot(expected['cell'],cell)); continue
        if isinstance(cell.value,str) and cell.value==expected['value'] and expected.get('stored_value') is None and cell.number_format!=expected['format']:
            # The same text under another number format (which does not change how text reads): the cell as it is now.
            header_cells.append(snapshot(expected['cell'],cell)); continue
        if not same_cell(expected,cell):
            raise ValueError(f'source_layout: {where} header {expected["cell"]} reads {text(cell)!r}, reviewed {expected["value"]!r}; review the new layout')
        header_cells.append(expected)
    for coordinate, cell in sorted(cells.items(),key=lambda item:column_number(split(item[0])[0])):
        column, row = split(coordinate)
        if row==header_row and column_number(column)>boundary and text(cell)!='':
            header_cells.append(snapshot(coordinate,cell))
    rows, excluded = refresh_rows(table,cells,header_row,[c for _,c in sorted(year_columns.items())],where,others,alignment,residuals)
    refreshed = dict(table,source_sheet=sheet,sheet_index=sheet_index,year_columns={str(y):c for y,c in sorted(year_columns.items())},rows=rows,excluded_rows=excluded,header_cells=header_cells)
    if preliminary: refreshed['preliminary_years'] = preliminary
    else: refreshed.pop('preliminary_years',None)
    return {key:refreshed[key] for key in TABLE_KEYS if key in refreshed}

def align(table: dict,cells: dict[str,Cell],header_row: int,where: str,approved: set[tuple]=frozenset()) -> tuple[dict[int,int],list[int]]:
    """{reviewed row: current row} for every reviewed row of the table but those approved removed, and the current rows
    below the header."""
    columns = sorted({split(c['cell'])[0] for row in table['rows'] for c in row['label_cells']+row['code_cells']},key=column_number)
    def reviewed_signature(row):
        values = {split(c['cell'])[0]:comparable(c.get('stored_value',c['value'])) for c in row['label_cells']+row['code_cells']}
        return tuple(values.get(column,'') for column in columns)
    def current_signature(index):
        return tuple(comparable(text(cells.get(f'{column}{index}',EMPTY))) for column in columns)
    reviewed = sorted(table['rows'],key=lambda r:r['row_index'])
    last_row = max([split(c)[1] for c in cells]+[reviewed[-1]['row_index']])
    candidates = list(range(header_row+1,last_row+1))
    if all(reviewed_signature(r)==current_signature(r['row_index']) for r in reviewed):
        return {r['row_index']:r['row_index'] for r in reviewed}, candidates
    def match(rows,indexes,within_section):
        """Rows found again in order; within one section, a row moved (Geostat reorders a section) is then found again
        as the section's one unplaced row with its code and label."""
        found = {}; lost = []
        matcher = difflib.SequenceMatcher(None,[reviewed_signature(r) for r in rows],[current_signature(i) for i in indexes],autojunk=False)
        for tag, a0, a1, b0, b1 in matcher.get_opcodes():
            if tag=='equal':
                for offset in range(a1-a0): found[rows[a0+offset]['row_index']] = indexes[b0+offset]
            elif tag in ('replace','delete'):
                lost.extend(rows[a0:a1])
        # A row with no label or code (an unlabelled remainder) is found again only where it still has annual figures.
        for row in [r for r in rows if r['row_index'] in found and not any(reviewed_signature(r))]:
            if not any(isinstance(cells.get(f'{c}{found[row["row_index"]]}',EMPTY).value,Decimal) or cells.get(f'{c}{found[row["row_index"]]}',EMPTY).value=='-' for c in table['year_columns'].values()):
                del found[row['row_index']]; lost.append(row)
        taken = set(found.values()); missing = []
        for row in lost:
            hits = [i for i in indexes if within_section and any(reviewed_signature(row)) and i not in taken and current_signature(i)==reviewed_signature(row)]
            if len(hits)==1: found[row['row_index']] = hits[0]; taken.add(hits[0])
            else: missing.append(row)
        return found, missing
    moved, missing = match(reviewed,candidates,False)
    if missing:
        # Geostat re-composed sections (some rows moved into a residual, others added or reordered), so a row of one
        # section may have been matched in another: align the totals and section subtotals first (each at the first
        # row with its label after the one before it), then the rows of each section within it.
        heads = {}
        for row in (r for r in reviewed if r['role'] in ('total','subtotal')):
            hits = [i for i in candidates if i>max(heads.values(),default=header_row) and current_signature(i)==reviewed_signature(row)]
            if hits: heads[row['row_index']] = hits[0]
        moved = dict(heads); missing = [r for r in reviewed if r['role'] in ('total','subtotal') and r['row_index'] not in heads]
        bounds = [(0,header_row)]+sorted(heads.items())+[(float('inf'),float('inf'))]
        for (old,new),(old_end,new_end) in zip(bounds,bounds[1:]):
            rows = [r for r in reviewed if old<r['row_index']<old_end and r['role'] not in ('total','subtotal')]
            found, lost = match(rows,[i for i in candidates if new<i<new_end],True)
            moved.update(found); missing.extend(lost)
        missing = [r for r in sorted(missing,key=lambda r:r['row_index']) if removal_key(table['source_id'],r) not in approved]
    if missing:
        names = '; '.join(f'row {r["row_index"]} {row_label(r)!r} ({r["item_id"]})' for r in missing[:10])
        raise ValueError(f'source_layout: {where} no longer has {len(missing)} reviewed row(s), removed or relabelled: {names}{" ..." if len(missing)>10 else ""}; no official row may be dropped')
    return moved, candidates

def refresh_rows(table: dict,cells: dict[str,Cell],header_row: int,year_columns: list[str],where: str,others: set[int],alignment: tuple,residuals: set[str]) -> tuple[list[dict],list[dict]]:
    moved, candidates = alignment
    reviewed = sorted(table['rows'],key=lambda r:r['row_index'])
    def annual(index):
        return any(isinstance(cells.get(f'{c}{index}',EMPTY).value,Decimal) or cells.get(f'{c}{index}',EMPTY).value=='-' for c in year_columns)
    def move_cells(entries,index,code):
        result = []
        for entry in entries:
            coordinate = f'{split(entry["cell"])[0]}{index}'; cell = cells.get(coordinate,EMPTY)
            if code: result.append(dict(entry,cell=coordinate,**({'stored_value':text(cell)} if 'stored_value' in entry else {})))
            else: result.append(dict(entry,cell=coordinate))
        return result
    rows = []
    for row in reviewed:
        if row['row_index'] not in moved: continue
        index = moved[row['row_index']]
        rows.append(dict(row,row_index=index,label_cells=move_cells(row['label_cells'],index,False),code_cells=move_cells(row['code_cells'],index,True)))
    identity = len(moved)==len(reviewed) and all(old==new for old,new in moved.items())
    assigned = {r['row_index'] for r in rows}
    anchors = sorted(moved.items())
    def place(index):
        offset = 0
        for old, new in anchors:
            if old>index: break
            offset = new-old
        return index+offset
    sub_annual = {place(e['row_index']):e['reason'] for e in table['excluded_rows'] if 'sub-annual' in e['reason']}
    kept = {e['row_index'] for e in table['excluded_rows']} if identity else set(sub_annual)
    order = sorted(rows,key=lambda r:r['row_index'])
    added = [new_row(i,order,cells,where,table,residuals) for i in candidates if i not in assigned and i not in others and i not in kept and annual(i)]
    keys = {(r['item_id'],json.dumps(r['dimensions'],sort_keys=True)) for r in rows}
    for row in added:
        if (row['item_id'],json.dumps(row['dimensions'],sort_keys=True)) in keys: raise ValueError(f'source_layout: {where} inserted row {row["row_index"]} repeats the identity {row["item_id"]}; review it')
    rows = sorted(rows+added,key=lambda r:r['row_index'])
    if identity: return rows, table['excluded_rows']
    assigned = {r['row_index'] for r in rows}
    reasons = Counter(e['reason'] for e in table['excluded_rows'] if 'sub-annual' not in e['reason'])
    reason = reasons.most_common(1)[0][0] if reasons else NO_DATA
    excluded = dict(sub_annual)
    for index in candidates:
        if index not in assigned and index not in others and index not in excluded: excluded[index] = reason
    if assigned & set(excluded): raise ValueError(f'source_layout: {where} a monthly row became a series row; review it')
    return rows, [{'row_index':i,'reason':r} for i,r in sorted(excluded.items())]

def new_row(index: int,order: list[dict],cells: dict[str,Cell],where: str,table: dict,residuals: set[str]) -> dict:
    """A row Geostat inserted, with the identity of its section's neighbouring coded row and its own code and label; a
    row without a code labelled as one of the family's reviewed residuals is a residual of that section."""
    from model import product_code
    before = [r for r in order if r['row_index']<index]; after = [r for r in order if r['row_index']>index]
    coded = lambda r: r is not None and r['role']=='detail' and len(r['code_cells'])==1 and len(r['label_cells'])==1 and ('product_code' in r['dimensions'] or 'partner_code' in r['dimensions'])
    previous = before[-1] if before else None; following = after[0] if after else None
    partner = lambda r: r is not None and r['role'] in ('detail','residual') and len(r['label_cells'])==1 and 'partner_code' in r['dimensions']
    neighbours = [r for r in (previous,following) if partner(r)]
    code_columns = {split(c['cell'])[0] for r in order if coded(r) and 'partner_code' in r['dimensions'] for c in r['code_cells']}
    if neighbours and len(code_columns)==1 and len({json.dumps(section(r),sort_keys=True) for r in neighbours})==1:
        label_cell = cells.get(f'{split(neighbours[0]["label_cells"][0]["cell"])[0]}{index}',EMPTY)
        if cells.get(f'{code_columns.pop()}{index}',EMPTY).value is None and text(label_cell).strip() in residuals:
            dimensions = dict(neighbours[0]['dimensions'],partner_code='',partner_label_en=text(label_cell))
            label_coordinate = f'{split(neighbours[0]["label_cells"][0]["cell"])[0]}{index}'
            return {'row_index':index,'role':'residual','item_id':f'partner.{table["source_id"]}.{table["sheet_index"]}.{index}','dimensions':dimensions,
                    'label_cells':[snapshot(label_coordinate,label_cell)],'code_cells':[]}
    templates = [r for r in (previous,following) if coded(r)]
    if len(templates)==2 and section(templates[0])!=section(templates[1]):
        raise ValueError(f'source_layout: {where} inserted row {index} sits between two sections; review it')
    label = ' | '.join(text(cells.get(f'{c}{index}',EMPTY)) for c in 'ABC')
    if not templates:
        raise ValueError(f'source_layout: {where} inserted row {index} ({label.strip(" |")!r}) has annual figures but no coded neighbour to take its identity from; review it')
    template = templates[0]
    code_coordinate = f'{split(template["code_cells"][0]["cell"])[0]}{index}'
    label_coordinate = f'{split(template["label_cells"][0]["cell"])[0]}{index}'
    code_cell = cells.get(code_coordinate,EMPTY); label_cell = cells.get(label_coordinate,EMPTY)
    dimensions = dict(template['dimensions'])
    if 'product_code' in dimensions:
        old_code = dimensions['product_code']; code = product_code(code_cell,dimensions['classification'])
        dimensions.update(product_code=code,product_label_en=text(label_cell))
    else:
        old_code = dimensions['partner_code']
        if not isinstance(code_cell.value,Decimal) or code_cell.value!=code_cell.value.to_integral_value(): raise ValueError(f'source_layout: {where} inserted row {index} has no country code; review it')
        code = str(int(code_cell.value)).zfill(3)
        dimensions.update(partner_code=code,partner_label_en=text(label_cell))
    if not template['item_id'].endswith(old_code) or not text(label_cell).strip():
        raise ValueError(f'source_layout: {where} inserted row {index} cannot take an identity from row {template["row_index"]}; review it')
    return {'row_index':index,'role':template['role'],'item_id':template['item_id'][:-len(old_code)]+code,'dimensions':dimensions,
            'label_cells':[snapshot(label_coordinate,label_cell)],'code_cells':[snapshot(code_coordinate,code_cell,True)]}

def refresh_layouts(sources: dict,reviewed: list[dict],package_root: Path) -> list[dict]:
    result = []; cache = {}; placed = {}
    located = []
    approved = approved_removals(sources,package_root)
    residuals = {}
    for table in reviewed:
        residuals.setdefault(table['family'],set()).update(row_label(r).strip() for r in table['rows'] if r['role']=='residual')
    for table in reviewed:
        path = package_root/sources[table['source_id']]['local_file']
        sheet, index = find_sheet(path,table['source_sheet'])
        if (path,sheet) not in cache: cache[(path,sheet)] = read_stored_sheet(path,sheet)
        alignment = align(table,cache[(path,sheet)],header_row_of(table),f'{table["source_id"]}:{sheet}',approved)
        own = set(alignment[0].values())
        placed.setdefault((path,sheet),[]).append(own)
        located.append((table,path,sheet,index,own,alignment))
    for table, path, sheet, index, own, alignment in located:
        others = set().union(*[rows for rows in placed[(path,sheet)] if rows is not own])
        result.append(refresh_table(table,cache[(path,sheet)],path,sheet,index,others,alignment,residuals[table['family']]))
    return result

def layout_bytes(tables: list[dict]) -> bytes:
    """source-layouts.json as written: each table's keys on their own lines, one compact row per line."""
    compact = lambda value: json.dumps(value,ensure_ascii=False,separators=(',',':'))
    lines = ['[']
    for t_index, table in enumerate(tables):
        lines.append('  {')
        keys = list(table)
        for k_index, key in enumerate(keys):
            comma = '' if k_index==len(keys)-1 else ','
            if key=='rows':
                lines.append('    "rows": [')
                lines.extend('      '+compact(row)+(',' if r_index<len(table['rows'])-1 else '') for r_index,row in enumerate(table['rows']))
                lines.append('    ]'+comma)
            else: lines.append(f'    {compact(key)}:{compact(table[key])}'+comma)
        lines.append('  }'+(',' if t_index<len(tables)-1 else ''))
    lines.append(']')
    return ('\n'.join(lines)+'\n').encode('utf-8')
