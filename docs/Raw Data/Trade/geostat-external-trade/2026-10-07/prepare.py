"""Offline deterministic research preparation; source acceptance is a separate gate."""
import argparse
from collections import Counter,defaultdict
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import archive
import layouts
from model import ALL_FIELDS,COMMON,DIMENSIONS
from read_goods import read_goods
from read_products import read_products
from read_regions_services import read_regions,read_services
from validation import RECONCILIATION_FIELDS,validate_observations

ROOT=Path(__file__).resolve().parent
MAX_CSV_BYTES=50_000_000
MANIFEST_FIELDS=('file','family','source_block','row_count','sha256','bytes')
DERIVED_FIELDS=('year','domain','dimension','item_id','indicator_id','value_usd','value_status','publication_status','input_source_refs','role')
COVERAGE_FIELDS=('family','flow','source_id','source_sheet','source_block','year','identity_count','numeric_count','blank_count','not_applicable_count','source_key_count','key_sha256')
FAMILY_FILES={'goods_national':'goods-national-annual.csv','goods_countries':'goods-countries-annual.csv','goods_domestic':'goods-domestic-annual.csv','goods_country_groups':'goods-country-groups-annual.csv','goods_regions':'goods-regions-annual.csv','services':'services-annual.csv'}

def csv_bytes(rows: list[dict],fields: tuple) -> bytes:
    output=io.StringIO(newline='')
    writer=csv.DictWriter(output,fieldnames=fields,extrasaction='ignore',lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
    return output.getvalue().encode('utf-8-sig')

def json_bytes(value: dict) -> bytes:
    return (json.dumps(value,ensure_ascii=False,indent=2,sort_keys=True)+'\n').encode('utf-8')

def chunk_csv(stem: str,rows: list[dict],fields: tuple) -> dict[str,bytes]:
    data=csv_bytes(rows,fields)
    if len(data)<=MAX_CSV_BYTES: return {stem+'.csv':data}
    years=defaultdict(list)
    for row in rows: years[row['year']].append(row)
    chunks={}
    for year,members in sorted(years.items()):
        payload=csv_bytes(members,fields)
        if len(payload)>MAX_CSV_BYTES: raise ValueError(f'artifact_size: whole year {year} exceeds file-handling limit')
        chunks[f'{stem}-{year}.csv']=payload
    return chunks

def manifest_bytes(artifacts: dict[str,bytes]) -> bytes:
    csv.field_size_limit(MAX_CSV_BYTES)
    records=[]
    for name,data in sorted(artifacts.items()):
        if name=='artifact-manifest.csv': continue
        if name.endswith('.csv'):
            count=sum(1 for _ in csv.DictReader(io.StringIO(data.decode('utf-8-sig'))))
        else: count=''
        family='source_observations' if name.startswith('source-observations/') else 'goods_products' if name.startswith('goods-products-annual/') else next((key for key,value in FAMILY_FILES.items() if value==name),'evidence')
        records.append(dict(file=name,family=family,source_block='',row_count=count,sha256=hashlib.sha256(data).hexdigest(),bytes=len(data)))
    return csv_bytes(records,MANIFEST_FIELDS)

def sync_artifacts(package_root: Path,artifacts: dict[str,bytes],write: bool) -> None:
    expected=set(artifacts)
    for directory in ('goods-products-annual','source-observations'):
        folder=package_root/directory
        actual={p.relative_to(package_root).as_posix() for p in folder.glob('*.csv')} if folder.exists() else set()
        if actual-expected: raise ValueError('artifact_mismatch: stale generated files '+repr(sorted(actual-expected)))
    for name,data in sorted(artifacts.items()):
        path=package_root/name
        if write:
            path.parent.mkdir(parents=True,exist_ok=True)
            if not path.exists() or path.read_bytes()!=data: path.write_bytes(data)
        elif not path.exists() or path.read_bytes()!=data:
            raise ValueError(f'artifact_mismatch: {name}')

def check_independent_evidence(evidence: dict,artifacts: dict[str,bytes]) -> None:
    inputs={name:hashlib.sha256(data).hexdigest() for name,data in artifacts.items() if name not in ('artifact-manifest.csv','independent-verification.json')}
    if evidence.get('input_artifact_sha256')!=inputs:
        raise ValueError('artifact_mismatch: independent evidence is stale for these artifact inputs')

def write_or_fail(path: Path,data: bytes,write: bool,stale: str) -> bool:
    """Writes `data` to `path` when it differs and `write` is set; otherwise a difference stops with `stale`."""
    if path.exists() and path.read_bytes()==data: return False
    if not write: raise ValueError(stale)
    path.write_bytes(data); return True

def inventory_guard(previous: dict,current: dict,approved: set[tuple]=frozenset()) -> None:
    """A new capture may add blocks, years and source cells; it may not lose any the reviewed inventory had, except one
    cell a year for each row approved-removals.csv lists for the edition on disk."""
    key=lambda b:tuple(b[f] for f in ('source_id','source_block','family','flow','year'))
    now={key(b):b for b in current['blocks']}
    removable=Counter(a[0] for a in approved)
    # The per-block allowance is safe only because align enforces the exact approved removals: a cell a year may go missing here
    # only if align has already matched it to a row approved-removals.csv lists.
    for block in previous['blocks']:
        found=now.get(key(block))
        if found is None: raise ValueError(f'source_inventory: block {key(block)} is no longer in the files; no official row may be dropped')
        if found['source_key_count']<block['source_key_count']-removable[block['source_id']]: raise ValueError(f'source_inventory: block {key(block)} has {found["source_key_count"]} source cells, reviewed {block["source_key_count"]}; no official row may be dropped')

def refresh_inputs(package_root: Path,write: bool) -> None:
    """Manifests from the source-archives rows, layouts from the workbooks and, when either changed, the observation
    inventory from a fresh independent capture. With write unset, any difference stops the check."""
    for name,data in archive.manifest_bytes(package_root,archive.manifest_records(package_root)).items():
        write_or_fail(package_root/name,data,write,f'source_inventory: {name} differs from the source-archives rows; run prepare.py --write')
    sources=archive.load_verified_sources(package_root)
    reviewed=json.loads((package_root/'source-layouts.json').read_text(encoding='utf-8'))
    write_or_fail(package_root/'source-layouts.json',layouts.layout_bytes(layouts.refresh_layouts(sources,reviewed,package_root)),write,'source_layout: source-layouts.json is stale for the workbooks on disk; run prepare.py --write')
    path=package_root/'expected-observation-inventory.json'
    previous=json.loads(path.read_text(encoding='utf-8'))
    fingerprints={'full_manifest_sha256':'full-source-manifest.json','layout_sha256':'source-layouts.json'}
    if write and any(previous[k]!=hashlib.sha256((package_root/n).read_bytes()).hexdigest() for k,n in fingerprints.items()):
        import verify_independent
        current=verify_independent.capture_inventory(package_root)
        inventory_guard(previous,current,layouts.approved_removals(sources,package_root))
        path.write_bytes((json.dumps(current,ensure_ascii=False,indent=2)+'\n').encode('utf-8'))

def archive_text(package_root: Path,layout_tables: list[dict]) -> tuple[Path,str,str]:
    """The source-archives register with each workbook row's year coverage rewritten from the years read."""
    register,text,rows=archive.archive_rows(package_root)
    years=defaultdict(set)
    for table in layout_tables: years[table['source_id']].update(int(y) for y in table['year_columns'])
    updated=text
    for row in rows.values():
        if row['source_id'] not in years: continue
        coverage=f'{min(years[row["source_id"]])}-{max(years[row["source_id"]])}'
        if row['year']!=coverage:
            updated=re.sub(rf'^({re.escape(row["source_id"])},{re.escape(row["dataset_id"])},){re.escape(row["year"])},',rf'\g<1>{coverage},',updated,count=1,flags=re.M)
    return register,text,updated

def prepare_package(package_root: Path) -> tuple[list[dict],dict[str,bytes],dict]:
    sources=archive.load_verified_sources(package_root)
    layouts=archive.load_layouts(sources,package_root)
    inventory=json.loads((package_root/'expected-observation-inventory.json').read_text(encoding='utf-8'))
    with (package_root/'identity-review.csv').open(encoding='utf-8-sig',newline='') as stream: identities=list(csv.DictReader(stream))
    rows=read_goods(sources,layouts,package_root)+read_products(sources,layouts,package_root)+read_regions(sources,layouts,package_root)+read_services(sources,layouts,package_root)
    report=validate_observations(rows,inventory,identities)
    artifacts={}
    ordering=lambda r:tuple(r.get(f,'') for f in ('family','flow','year','dimension','geography_id','classification','product_code','partner_code','service_id','role','source_id','source_sheet','source_cell'))
    ordered=sorted(rows,key=ordering)
    primary=[r for r in ordered if r['role']!='supporting']
    for family,name in FAMILY_FILES.items():
        artifacts[name]=csv_bytes([r for r in primary if r['family']==family],DIMENSIONS[family]+COMMON)
    products=defaultdict(list); observed=defaultdict(list)
    sheet_indices={(t['source_id'],t['source_sheet']):t['sheet_index'] for t in layouts}
    for row in primary:
        if row['family']=='goods_products': products[(row['classification'],row['source_block'])].append(row)
    for row in ordered: observed[(row['source_id'],row['source_sheet'],row['source_block'])].append(row)
    for (classification,block),members in sorted(products.items()):
        artifacts.update(chunk_csv(f'goods-products-annual/{classification}-{block}',members,DIMENSIONS['goods_products']+COMMON))
    for (source_id,sheet,block),members in sorted(observed.items()):
        artifacts.update(chunk_csv(f'source-observations/{source_id}-{sheet_indices[(source_id,sheet)]:02d}-{block}',members,ALL_FIELDS))
    coverage=[]
    for block in inventory['blocks']:
        row={f:block.get(f,'') for f in COVERAGE_FIELDS}
        row.update(numeric_count=block['status_counts'].get('numeric',0),blank_count=block['status_counts'].get('blank',0),not_applicable_count=block['status_counts'].get('not_applicable',0));coverage.append(row)
    artifacts['coverage.csv']=csv_bytes(coverage,COVERAGE_FIELDS)
    artifacts['derived-annual.csv']=csv_bytes(report['derived'],DERIVED_FIELDS)
    artifacts['prepared-reconciliation.csv']=csv_bytes(report['reconciliations'],RECONCILIATION_FIELDS)
    summary={k:v for k,v in report.items() if k not in ('reconciliations','derived')}
    summary['primary_observations']=len(primary)
    summary['input_sha256']={name:hashlib.sha256((package_root/name).read_bytes()).hexdigest() for name in ('full-source-manifest.json','source-layouts.json','expected-observation-inventory.json','identity-review.csv','source-limitations.csv','source-comparison-exceptions.json','unresolved-source-issues.json','approved-removals.csv')}
    artifacts['prepared-validation.json']=json_bytes(summary)
    evidence=package_root/'independent-verification.json'
    if evidence.exists(): artifacts['independent-verification.json']=evidence.read_bytes()
    artifacts['artifact-manifest.csv']=manifest_bytes(artifacts)
    return rows,artifacts,summary

def write_or_check(package_root: Path,write: bool) -> dict:
    refresh_inputs(package_root,write)
    rows,artifacts,report=prepare_package(package_root)
    sync_artifacts(package_root,artifacts,write)
    register,text,updated=archive_text(package_root,json.loads((package_root/'source-layouts.json').read_text(encoding='utf-8')))
    if updated!=text:
        if not write: raise ValueError(f'source_inventory: the year coverage in {register.name} is stale; run prepare.py --write')
        register.write_bytes(b'\xef\xbb\xbf'+updated.encode('utf-8'))
    evidence=package_root/'independent-verification.json'
    if not write and evidence.exists():
        recorded=json.loads(evidence.read_text(encoding='utf-8'))
        check_independent_evidence(recorded,artifacts)
        if recorded.get('verifier_sha256')!=hashlib.sha256((package_root/'verify_independent.py').read_bytes()).hexdigest():
            raise ValueError('artifact_mismatch: independent evidence predates the current verifier')
    return report

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--write',action='store_true');group.add_argument('--check',action='store_true');group.add_argument('--acceptance',action='store_true')
    args=parser.parse_args()
    report=write_or_check(ROOT,args.write)
    print(json.dumps({k:v for k,v in report.items() if k not in ('input_sha256','unresolved_source_issues')},indent=2))
    if report['unresolved_source_issues']:
        issues='; '.join(f'{r["check"]} {r["flow"]} {r["year"]} {r["item_id"]}' for r in report['unresolved_source_issues'])
        print(f'Source acceptance is held: {len(report["unresolved_source_issues"])} recorded publisher discrepancies remain unresolved ({issues}). Reproduction success is not source acceptance.')
    return 2 if args.acceptance and report['unresolved_source_issues'] else 0

if __name__=='__main__':
    sys.exit(main())
