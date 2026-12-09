import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describeCoverage } from "../../lib/factQuery/describeCoverage";
import { ID_MAX_LENGTH } from "../../lib/factQuery/schemas";
import { MUNICIPAL_PER_RESIDENT_YEAR } from "../../lib/explorer/municipalData";
import { serverInstructions } from "../../lib/mcp/instructions";
import { loadPackagedSnapshot } from "../../lib/mcp/snapshot";
import { TOOLS, createMcpServer } from "../../lib/mcp/tools";

// Passes straight through to the real catalogue; the spy only counts calls, so
// a test can see whether a request rebuilt the coverage text or reused it.
vi.mock("../../lib/factQuery/describeCoverage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/factQuery/describeCoverage")>();
  return { ...actual, describeCoverage: vi.fn(actual.describeCoverage) };
});

async function connected(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([createMcpServer().connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

const TOOL_NAMES = [
  "compare",
  "describe_coverage",
  "get_sources",
  "query_debt",
  "query_deficit",
  "query_economic_sectors",
  "query_gdp",
  "query_indicators",
  "query_inflation",
  "query_inflation_products",
  "query_ministries",
  "query_municipal",
  "query_national",
  "query_regional_economies",
  "rank",
];

describe("MCP tool surface", () => {
  // Claude Code cuts server instructions at 4,096 characters (2,048 before v2.1.296),
  // so every rule that changes an answer has to sit inside that, and the pins below
  // check behaviour (the rule is there, the text fits) rather than a heading or a
  // sentence's wording.
  it("fits Claude Code's 4,096-character cap and carries every answer-changing rule", () => {
    const text = serverInstructions();
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text.split("\n\n")[0]!.length).toBeLessThanOrEqual(512);
    for (const rule of ["SIGNED", "Always keep the sign", "revenue minus expenditure is NOT a deficit",
      "Missing is not zero", "websitePages", "Do not put them in the answer",
      "messageKa/messageEn", "https://fiscal.ge/downloads/data/sources.json", "CC BY 4.0",
      "preceding December", "index_100", "result_too_large", "quote from it with the link", "never from memory"]) expect(text).toContain(rule);
    // The schema history is for developers and lives on /connect.
    expect(text).not.toMatch(/[Ss]chema 1\.\d/);
  });

  it("says the topic tool serves every other chart page, with school years and survey estimates", () => {
    const text = serverInstructions();
    expect(text).toContain("through query_indicators, every other chart page on the site");
    expect(text).toContain("school years print as 2025/26");
    expect(text).toContain("survey figures are estimates");
    expect(text).toContain("For non-data website pages");
  });

  // The pointer the instructions used to give for unemployment is now the search's to give: the served dataset and its page.
  it.each([
    { search: "unemployment", url: "https://fiscal.ge/en/explorer/unemployment/overview", field: "pageUrlEn" },
    { search: "უმუშევრობა", url: "https://fiscal.ge/explorer/unemployment/overview", field: "pageUrlKa" },
  ])("answers a $search search with the unemployment overview dataset and its page", ({ search, url, field }) => {
    const response = describeCoverage(loadPackagedSnapshot(), { search });
    if (response.kind !== "catalogue") throw new Error("expected a catalogue");
    const datasets = (response.data as { datasets: Record<string, unknown>[] }).datasets;
    expect(datasets[0]).toMatchObject({ datasetId: "unemployment-overview", [field]: url });
  });

  it("puts the complete discovery-to-evidence workflow in the opening 512 characters", () => {
    const opening = serverInstructions().split("\n\n")[0]!;
    expect(opening.length).toBeLessThanOrEqual(512);
    for (const required of ["describe_coverage", "short keywords", "returned IDs", "supported measures", "expectedDataVersion", "units", "missing values", "projections", "caveats", "original documents", "Fiscal.ge", "product", "series and dates", "published files", "bulk"]) {
      expect(opening).toContain(required);
    }
  });

  // Tool descriptions are cut at the same kind of cap, and Tasks that add rules to
  // them must not push one over.
  it("keeps every tool description within 2,048 characters", async () => {
    const { tools } = await (await connected()).listTools();
    for (const tool of tools) expect((tool.description ?? "").length, tool.name).toBeLessThanOrEqual(2048);
  });

  // Owner review B: a severe caveat narrowed to the returned rows can have an empty `affects`, and a client following
  // "show every severe caveat next to its figure" would pin it to a figure it does not concern.
  it("tells a client not to attach a ranking caveat that names no returned row to a returned figure", async () => {
    const client = await connected();
    try {
      const { tools } = await client.listTools();
      const description = tools.find(tool => tool.name === "rank")!.description!;
      expect(description).toContain("A caveat whose affects is empty and that carries affectsOtherCount concerns only rows that were not returned; each entry's caveatIds is its per-row link; do not attach such a caveat to a returned figure.");
      const affectsOtherCount = (tools.find(tool => tool.name === "rank")!.outputSchema as unknown as { properties: { meta: { properties: { caveats: { items: { properties: { affectsOtherCount: { description?: string } } } } } } } }).properties.meta.properties.caveats.items.properties.affectsOtherCount;
      expect(affectsOtherCount.description).toContain("not returned");
      expect(affectsOtherCount.description).toContain("caveatIds");
    } finally { await client.close(); }
  });

  it("teaches recovery from empty phrase searches without treating them as absent data", async () => {
    const instructions = serverInstructions();
    expect(instructions).toContain("principal word");
    expect(instructions).toContain("not proof that the data is absent");
    const client = await connected();
    try {
      const { tools } = await client.listTools();
      const discovery = tools.find(tool => tool.name === "describe_coverage")!.description!;
      expect(discovery).toContain("one meaningful keyword");
      expect(discovery).toContain("phrase returns no matches");
      expect(discovery).toContain("browse the named dataset");
      // Owner review: a some-words answer is not proof that the rest is not served (D-2), an empty answer still
      // reports all_words (A-M4, D-12), and website pages come only from a search without a datasetId (A-M8).
      expect(discovery).not.toContain("the data is not served here");
      expect(discovery).toContain("all_words with no entries means nothing matched");
      expect(discovery).toContain("websitePages");
      expect(serverInstructions()).toContain("a search without datasetId returns websitePages");
    } finally {
      await client.close();
    }
  });

  it.each([
    { name: "get_sources", args: { sourceIds: ["source.geostat_cpi_yoy"] }, guidance: "fewer source IDs" },
    { name: "describe_coverage", args: { datasetId: "inflation" }, guidance: "short search term" },
  ])("preserves $name recovery through the registered tool callback", async ({ name, args, guidance }) => {
    const tool = TOOLS.find(tool => tool.name === name)!;
    const response = tool.run(loadPackagedSnapshot(), args);
    if (response.kind === "error") throw new Error("Expected data");
    response.meta.generatedAt += "x".repeat(512 * 1024);
    const run = vi.spyOn(tool, "run").mockReturnValue(response);
    const client = await connected();
    try {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      const text = (result.content as { text: string }[])[0]!.text;
      expect(text).toContain("result_too_large");
      expect(text).toContain(guidance);
      expect(text).not.toContain("0 cells");
      expect(text).toContain("https://fiscal.ge/downloads/data/manifest.json");
    } finally {
      run.mockRestore();
      await client.close();
    }
  });

  it("preflights 501 product output cells before calculation while accepting a long input span", async () => {
    const product = TOOLS.find(tool => tool.name === "query_inflation_products");
    expect(product).toBeDefined();
    const calculate = vi.spyOn(product!, "run");
    const client = await connected();
    try {
      const refused = await client.callTool({ name: "query_inflation_products", arguments: {
        seriesIds: loadPackagedSnapshot().inflationProducts.catalogue.slice(0, 167).map(product => product.productId),
        measure: "yoy_pct", fromPeriod: "2026-06", toPeriod: "2026-08",
      } });
      expect(refused.isError).toBe(true);
      expect((refused.content as { text: string }[])[0]!.text).toContain("result_too_large");
      expect(calculate).not.toHaveBeenCalled();
      const endpoint = await client.callTool({ name: "query_inflation_products", arguments: {
        seriesIds: ["cpi.product.p0001", "cpi.product.p0002", "cpi.product.p0003", "cpi.product.p0004", "cpi.product.p0005"],
        measure: "cumulative_pct", startYear: 2015, fromPeriod: "2026-08", toPeriod: "2026-08",
      } });
      expect(endpoint.isError).toBeFalsy();
      expect(endpoint.structuredContent).toMatchObject({ data: { coverage: { expectedCount: 5 } } });
      expect((endpoint.structuredContent as { data: { observations: { calculationBasePeriod: string }[] } }).data.observations.every(row => row.calculationBasePeriod === "2014-12")).toBe(true);
    } finally {
      calculate.mockRestore();
      await client.close();
    }
  });
  it("advertises exactly the read-only query functions", async () => {
    const { tools } = await (await connected()).listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(tool.description!.length, tool.name).toBeGreaterThan(40);
    }
  });

  // The .refine() constraints do not survive into JSON Schema - the SDK routes
  // Zod v4 through toJSONSchema, which cannot express a cross-field rule. A
  // model that cannot see them must be told them in words, or it will guess and
  // get an error it has no way to interpret.
  it("states in prose the constraints JSON Schema cannot express", async () => {
    const { tools } = await (await connected()).listTools();
    const compare = tools.find((tool) => tool.name === "compare")!;
    const rank = tools.find((tool) => tool.name === "rank")!;

    expect(compare.description).toMatch(/fromYear/);
    expect(rank.description).toMatch(/fromYear/);
    expect(rank.description).toMatch(/entityType/);
  });

  it("answers a real call with structured content and text", async () => {
    const result = await (await connected()).callTool({
      name: "query_national",
      arguments: { side: "expenditure", seriesIds: ["expenditure.total"], years: [2024], measure: "amount_gel" },
    });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { kind: string }).kind).toBe("observations");
    expect((result.content as { type: string; text: string }[])[0]!.text).toContain("2024");
  });

  it("returns the bilingual expenditure example through the SDK's declared output schema", async () => {
    const client = await connected();
    try {
      const result = await client.callTool({ name: "query_national", arguments: { side: "expenditure", seriesIds: ["spending.education"], years: [2025], measure: "amount_gel" } });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ data: { observations: [{
        entityLabelKa: "საქართველო", entityLabelEn: "Georgia", seriesLabelKa: "განათლება", seriesLabelEn: "Education",
        valueDefinitionEn: "Reviewed value in GEL at full precision.", missingReasonEn: null,
      }] } });
    } finally { await client.close(); }
  });

  it("returns a tool error, not a transport failure, for an unknown series", async () => {
    const result = await (await connected()).callTool({
      name: "query_national",
      arguments: { side: "expenditure", seriesIds: ["expenditure.not_a_series"], years: [2024], measure: "amount_gel" },
    });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]!.text).toContain("unknown_series");
  });

  // A shape failure is caught by the SDK against the registered inputSchema,
  // before our handler runs, so it comes back as the SDK's English
  // InvalidParams rather than the core's bilingual envelope. That is the
  // accepted cost of registering the schema at all - and registering it is what
  // stops most of these calls being made. What matters is that the message is
  // ACTIONABLE: it must name the offending field and the valid options, not
  // just say "invalid".
  it("rejects a malformed argument with a message naming the field and its options", async () => {
    const result = await (await connected()).callTool({
      name: "query_national",
      arguments: { side: "sideways", seriesIds: [], years: [], measure: "amount_gel" },
    });
    const text = (result.content as { text: string }[])[0]!.text;

    expect(result.isError).toBe(true);
    expect(text).toContain("side");
    expect(text).toContain("revenue");
    expect(text).toContain("expenditure");
    expect(text).toContain("seriesIds");
  });

  // Every SEMANTIC error - the ones a model actually hits once its arguments
  // are well-formed - must still carry both languages, because this is the text
  // a Georgian-speaking user may be shown.
  it("carries Georgian and English on a semantic error", async () => {
    const result = await (await connected()).callTool({
      name: "query_municipal",
      arguments: { entityIds: ["11"], seriesIds: ["municipal.total"], years: [1997], measure: "amount_gel" },
    });
    const text = (result.content as { text: string }[])[0]!.text;

    expect(result.isError).toBe(true);
    // Georgian script present, and an English sentence alongside it.
    expect(text).toMatch(/[Ⴀ-ჿ]/);
    expect(text).toMatch(/[a-z]{4,}\s+[a-z]{4,}/i);
  });

  it("refuses an oversized request rather than truncating it, before running the query", async () => {
    const run = vi.spyOn(TOOLS.find((tool) => tool.name === "query_municipal")!, "run");
    try {
      const result = await (await connected()).callTool({
        name: "query_municipal",
        arguments: {
          // 14 municipalities x 7 series x 11 years = 1,078 cells, over the 500 cap.
          entityIds: ["04", "06", "07", "08", "09", "10", "11", "12", "13", "14", "15", "16", "17", "18"],
          seriesIds: [
            "municipal.total", "municipal.education", "municipal.health", "municipal.social_protection",
            "municipal.housing_communal", "municipal.recreation_culture", "municipal.economic_affairs",
          ],
          years: [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025],
          measure: "amount_gel",
        },
      });

      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0]!.text).toContain("result_too_large");
      expect((result.content as { text: string }[])[0]!.text).toContain("/downloads/data/");
      // Rejected before the query runs (moved from reviewRegression.test.ts).
      expect(run).not.toHaveBeenCalled();
    } finally {
      run.mockRestore();
    }
  });

  it("requires an all-regions regional request to be narrowed instead of truncating it", async () => {
    const result = await (await connected()).callTool({
      name: "query_regional_economies",
      arguments: { measure: "amount_gel" },
    });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]!.text).toContain("result_too_large");
    expect((result.content as { text: string }[])[0]!.text).toContain("/downloads/data/");
  });

  it("tells the client what the service is for and what it must not claim", () => {
    // Spec 13: the truth policy is part of the contract, not decoration.
    const instructions = serverInstructions();

    expect(instructions).toContain("CC BY 4.0");
    expect(instructions).toContain("GEL");

    // The reader is a citizen, not a developer. Without this the model treats an
    // id as a precise technical term worth quoting, and answers came back with
    // "შემოსავლების (national-revenue)" - a database token in a sentence about
    // public money.
    expect(instructions).toContain("developer reading an API");
    expect(instructions).toContain("Do not put them in the answer");
    // The code must not be named as the thing that marks the boundary, or the
    // model repeats the code.
    expect(instructions).not.toContain("The budget_scopes_differ");
    expect(instructions.toLowerCase()).toMatch(/caveat|limitation/);
    expect(instructions.toLowerCase()).toContain("deficit");
    expect(instructions.toLowerCase()).toMatch(/never estimate|do not estimate/);
    expect(TOOLS).toHaveLength(TOOL_NAMES.length);
  });

  // Coverage ranges live in the tool descriptions, read from the catalogue, and the
  // instructions state none. This one had already drifted before it shipped: the
  // text said ministries covered 2005-2025 while the catalogue said 2004-2025.
  it("states coverage from the catalogue rather than a hardcoded range", async () => {
    const { tools } = await (await connected()).listTools();
    const ministries = tools.find((tool) => tool.name === "query_ministries")!;

    expect(ministries.description).toMatch(/\d{4}-\d{4}/);
  });

  // Revenue is consolidated receipts; expenditure is state-budget expenditure.
  // A client told they are both "state budget" has been handed the premise for
  // a deficit subtraction the whole caveat exists to prevent.
  it("names the two national accounting boundaries as different", () => {
    const instructions = serverInstructions();

    expect(instructions).toContain("consolidated budget RECEIPTS");
    expect(instructions).toContain("STATE-BUDGET expenditure");
  });

  // The sector bullet carried its measure years as text ("cover2010–2025"), so
  // they would have gone stale on the next data refresh - and lost their spaces
  // on the way in.
  it("states economic-sector measure years from the data", async () => {
    const snapshot = loadPackagedSnapshot();
    const range = (measure: string) => {
      const years = snapshot.economicSectors.facts.filter((fact) => fact.measure === measure).map((fact) => fact.year);
      return `${Math.min(...years)}-${Math.max(...years)}`;
    };
    const { tools } = await (await connected()).listTools();
    const sectors = tools.find((tool) => tool.name === "query_economic_sectors")!;

    expect(sectors.description).toContain(`shares cover ${range("nominal")}`);
    expect(sectors.description).toContain(`real growth covers ${range("real_growth")}`);
  });

  it("counts the datasets describe_coverage searches rather than naming a number", async () => {
    const snapshot = loadPackagedSnapshot();
    const catalogue = describeCoverage(snapshot, {});
    if (catalogue.kind !== "catalogue") throw new Error("Expected catalogue");
    const count = (catalogue.data as { datasets: unknown[] }).datasets.length;
    const { tools } = await (await connected()).listTools();

    expect(tools.find((tool) => tool.name === "describe_coverage")!.description).toContain(`all ${count} datasets`);
  });

  it("never glues a number to the word before it", async () => {
    const { tools } = await (await connected()).listTools();
    const texts = [...tools.map((tool) => tool.description ?? ""), serverInstructions()];
    // A glued year ("cover2010") is the regression. Measure ids such as avg12_pct
    // legitimately put a digit after a letter.
    for (const text of texts) expect(text).not.toMatch(/[a-z]\d{4}/i);
  });

  // GDP is served in USD, constant-2015 USD and percent, and carries published
  // and preliminary statuses. Telling a client that every amount is nominal GEL
  // with an actual/planned/projection basis is false of two datasets.
  it("does not describe every value as nominal GEL with a budget basis", () => {
    const instructions = serverInstructions();

    expect(instructions).not.toContain("All amounts are nominal GEL");
    expect(instructions).toContain('"published"');
    expect(instructions).toContain('"preliminary"');
    expect(instructions).toContain("constant-2015 USD");
  });

  it("answers query_inflation with a monthly period in structured content", async () => {
    const client = await connected();
    const result = await client.callTool({
      name: "query_inflation",
      arguments: { seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: "2026-08", toPeriod: "2026-08" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { observations: [{ period: "2026-08", unit: "percent" }] } });
    // The text twin must name the month, or a year of months reads as twelve identical "2026" rows.
    expect((result.content as { text: string }[])[0]!.text).toContain("\t2026-08\tyoy_pct\t5.6479\t");
  });

  it("transports city-specific coverage and keeps the published value and missing-start text", async () => {
    const client = await connected();
    try {
      const batumi = await client.callTool({ name: "query_inflation", arguments: { entityIds: ["city.batumi"], seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: "2026-08", toPeriod: "2026-08" } });
      expect(batumi.isError).toBeFalsy();
      expect(batumi.structuredContent).toMatchObject({ data: { observations: [{ value: 7.0857 }], coverage: { availablePeriods: ["2016-01", "2026-09"] } } });
      expect((batumi.content as { text: string }[])[0]!.text).toContain("\t2026-08\tyoy_pct\t7.0857\t");

      const zugdidi = await client.callTool({ name: "query_inflation", arguments: { entityIds: ["city.zugdidi"], seriesIds: ["cpi.headline"], measure: "avg12_pct", fromPeriod: "2016-06", toPeriod: "2016-06" } });
      expect(zugdidi.isError).toBeFalsy();
      expect(zugdidi.structuredContent).toMatchObject({ status: "empty", data: { observations: [{ value: null }], coverage: { availablePeriods: ["2017-12", "2026-09"] } } });
      expect((zugdidi.content as { text: string }[])[0]!.text).toContain("2017-12");
    } finally { await client.close(); }
  });

  it("names both months of an inflation comparison in the text twin", async () => {
    const client = await connected();
    const result = await client.callTool({
      name: "compare",
      arguments: { target: { dataset: "inflation", seriesIds: ["cpi.headline"] }, fromPeriod: "2025-08", toPeriod: "2026-08", measure: "yoy_pct" },
    });
    expect(result.isError).toBeFalsy();
    expect((result.content as { text: string }[])[0]!.text).toContain("\t2025-08→2026-08\t");
  });

  it("refuses an oversized inflation request before calculating it", async () => {
    const client = await connected();
    const snapshot = loadPackagedSnapshot();
    const result = await client.callTool({
      name: "query_inflation",
      arguments: { seriesIds: snapshot.inflation.groups.map((group) => group.id), measure: "yoy_pct", fromPeriod: "2025-01", toPeriod: "2025-12" },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]!.text).toContain("result_too_large");
  });

  // The binding MCP gate is LIMITS.resultBytes (512 KiB, both representations), not
  // the 500-cell cap, and inflation rows carry long bilingual definitions. A year of
  // division contributions is the everyday contributions question, so it must fit.
  it("fits a year of division contributions within the response-size limit", async () => {
    const client = await connected();
    const snapshot = loadPackagedSnapshot();
    const divisions = snapshot.inflation.groups.filter((group) => group.level === "division").map((group) => group.id);
    const result = await client.callTool({
      name: "query_inflation",
      arguments: { seriesIds: divisions, measure: "contribution_pp", fromPeriod: "2025-01", toPeriod: "2025-12" },
    });
    expect(result.isError).toBeFalsy();
  });

  // The headline grows by a row every month. Before definitions moved to a legend the
  // full history was 505 KiB of 512 and would have been refused within a few releases.
  it("fits the full published headline history and prints its definition once", async () => {
    const client = await connected();
    const periods = loadPackagedSnapshot()
      .inflation.facts.filter((fact) => fact.seriesId === "cpi.headline" && fact.measure === "yoy_pct")
      .map((fact) => fact.period)
      .sort();
    const result = await client.callTool({
      name: "query_inflation",
      arguments: { seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: periods[0], toPeriod: periods.at(-1) },
    });
    expect(result.isError).toBeFalsy();
    const observations = (result.structuredContent as { data: { observations: { valueDefinitionEn: string }[] } }).data.observations;
    expect(observations.length).toBe(periods.length);
    const text = (result.content as { text: string }[])[0]!.text;
    expect(text.split(observations[0]!.valueDefinitionEn)).toHaveLength(2);
    expect(text).toContain("\tinflation:yoy_pct\t");
    // Headroom, so the test fails years before production would refuse the call.
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(0.85 * 512 * 1024);
  });

  it("tells clients inflation is the one monthly dataset", () => {
    const instructions = serverInstructions();
    expect(instructions).toContain("INFLATION");
    expect(instructions).toContain("only monthly dataset");
    expect(instructions).not.toContain("Quarterly or monthly data, live budget execution");
  });

  // Every request builds a fresh server, so before this cache each one - even a
  // ping - rebuilt the whole catalogue to write the descriptions (U30-01).
  it("the second request reuses the cached coverage", () => {
    createMcpServer();
    vi.mocked(describeCoverage).mockClear();
    createMcpServer();
    expect(describeCoverage).not.toHaveBeenCalled();
  });

  // Each session downloads this before its first question (U30-03). It was
  // 120 KB; the integer bounds and empty `additionalProperties` Zod emitted
  // carried nothing. Most of what remains is the evidence envelope each of the
  // 14 output schemas must declare in full, because MCP gives tools no way to
  // share a definition. query_indicators added a 15th tool, and its output schema
  // must declare that envelope in full too, so it costs ~6 KB: the bound is 125 KiB.
  it("tools/list stays under 125 KB", async () => {
    const client = await connected();
    try {
      const listed = await client.listTools();
      expect(Buffer.byteLength(JSON.stringify(listed), "utf8")).toBeLessThan(125 * 1024);
      expect(JSON.stringify(listed)).not.toContain("9007199254740991");
    } finally { await client.close(); }
  });

  // A narrow lookup used to ship the whole catalogue with it (U30-08).
  it("a search returns only matching entries", async () => {
    const client = await connected();
    try {
      const all = await client.callTool({ name: "describe_coverage", arguments: {} });
      const batumi = await client.callTool({ name: "describe_coverage", arguments: { search: "Batumi" } });
      const found = batumi.structuredContent as { status: string; data: { datasets: { datasetId: string }[]; entities: { datasetId: string }[]; series: { datasetId: string }[]; exclusions: unknown[] } };
      expect(found.status).toBe("ok");
      // A dataset is listed for a matching place or a matching series (Largest electricity users' Batumi Oil Terminal).
      expect(found.data.datasets.map(dataset => dataset.datasetId).sort()).toEqual([...new Set([...found.data.entities, ...found.data.series].map(entry => entry.datasetId))].sort());
      expect(found.data.exclusions).toEqual([]);
      expect(Buffer.byteLength(JSON.stringify(batumi))).toBeLessThan(Buffer.byteLength(JSON.stringify(all)) / 2);

      const nothing = await client.callTool({ name: "describe_coverage", arguments: { search: "zzzznotathing" } });
      expect(nothing.structuredContent).toMatchObject({ status: "empty", data: { datasets: [], series: [], entities: [], exclusions: [] } });

      const excluded = await client.callTool({ name: "describe_coverage", arguments: { search: "05" } });
      expect((excluded.structuredContent as { data: { exclusions: { entityId: string }[] } }).data.exclusions.map(exclusion => exclusion.entityId)).toEqual(["05"]);
    } finally { await client.close(); }
  });

  // English-language clients saw Georgian-only titles on most tools (U30-12).
  it("titles every tool in Georgian and English", async () => {
    const { tools } = await (await connected()).listTools();
    for (const tool of tools) expect(tool.title, tool.name).toMatch(/^\p{Script=Georgian}[^/]* \/ [A-Z][A-Za-z ,-]+$/u);
  });

  // An unknown id is echoed back (twice, and in the valid choices), so an
  // uncapped one reflected 32 KiB of caller text into what the model reads (U30-07).
  it("refuses an over-long id before echoing it", async () => {
    const result = await (await connected()).callTool({
      name: "query_national",
      arguments: { side: "revenue", seriesIds: ["a".repeat(30_000)], years: [2024], measure: "amount_gel" },
    });
    const text = (result.content as { text: string }[])[0]!.text;
    expect(result.isError).toBe(true);
    expect(text.length).toBeLessThan(2_000);
  });

  it("fits every published id inside the id length limit", () => {
    const longest = [...JSON.stringify(loadPackagedSnapshot()).matchAll(/"(?:\w*Id|id|code)":"([^"]*)"/g)].reduce((max, match) => Math.max(max, match[1]!.length), 0);
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(ID_MAX_LENGTH);
  });

  // The counts in the text are read from the snapshot like the year ranges are,
  // so a new region, city or year cannot leave a stale number behind (U30-09).
  it("states regional, city and municipal counts from the snapshot", async () => {
    const snapshot = loadPackagedSnapshot();
    const { tools } = await (await connected()).listTools();
    const describe = (name: string) => tools.find((tool) => tool.name === name)!.description!;
    const regionalYears = snapshot.regionalEconomies.facts.map((fact) => fact.year);
    const activities = snapshot.regionalEconomies.registry.filter((series) => series.classificationCode !== null).length;
    const cities = snapshot.inflation.cityEntities;

    expect(describe("query_regional_economies")).toContain(`${activities} NACE Rev.2 economic activities for Georgia's ${snapshot.regionalEconomies.regions.length} published regions`);
    expect(describe("query_regional_economies")).toContain(`No year after ${Math.max(...regionalYears)}`);
    expect(describe("query_inflation")).toContain(`the ${cities.length} city.* ids from describe_coverage — ${cities.map((city) => city.labelEn).join(", ")} —`);
    expect(describe("query_municipal")).toContain(`for ${snapshot.municipal.municipalities.length} municipalities, ${snapshot.municipal.regions.length} regions`);
    expect(describe("query_municipal")).toContain(`gel_per_resident (${MUNICIPAL_PER_RESIDENT_YEAR} municipality/region totals only)`);

    expect(serverInstructions()).not.toMatch(/No 2025|Eleven regions|twenty NACE|six cities|12 divisions/i);
  });

  it("advertises query_indicators read-only, titled, and within its description budget", async () => {
    const client = await connected();
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((entry) => entry.name === "query_indicators")!;
      expect(tool.title).toBe("თემატური მონაცემები / Topic data");
      expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      expect(tool.description!.length).toBeLessThanOrEqual(700);
      expect(tool.description).toContain("a school year is its first year (year 2025 = 2025/26)");
      expect(tool.description).toContain("Missing is not zero");
    } finally { await client.close(); }
  });

  it("refuses 600 topic cells before running the query and names the dataset's CSV", async () => {
    const run = vi.spyOn(TOOLS.find((tool) => tool.name === "query_indicators")!, "run");
    const client = await connected();
    try {
      const dataset = loadPackagedSnapshot().topics.datasets.find((entry) => entry.page.datasetId === "education-schools")!;
      const entityIds = dataset.entities.filter((entity) => entity.entityType === "municipality").slice(0, 60).map((entity) => entity.entityId);
      expect(entityIds).toHaveLength(60);
      const result = await client.callTool({ name: "query_indicators", arguments: {
        datasetId: "education-schools", seriesIds: ["education.pupils.total"], entityIds, fromYear: 2016, toYear: 2025,
      } });
      const text = (result.content as { text: string }[])[0]!.text;
      expect(result.isError).toBe(true);
      expect(text).toContain("result_too_large");
      expect(text).toContain("600 cells");
      expect(text).toContain("https://fiscal.ge/downloads/data/topics/education-schools.csv");
      expect(text).not.toContain("manifest.json");
      expect(run).not.toHaveBeenCalled();

      const answered = await client.callTool({ name: "query_indicators", arguments: { datasetId: "education-schools", seriesIds: ["education.pupils.total"], entityIds: ["10"], years: [2025] } });
      expect(answered.isError).toBeFalsy();
      expect(answered.structuredContent).toMatchObject({ kind: "observations", data: { observations: [{ entityId: "10", value: 1137, periodLabel: "2025/26" }] } });
    } finally {
      run.mockRestore();
      await client.close();
    }
  });

  // Final review Minor 2: compare names its dataset in target.datasetId, and its refusal pointed to the manifest.
  it("refuses a topic comparison of 300 pairs with the dataset's CSV", async () => {
    const client = await connected();
    try {
      const dataset = loadPackagedSnapshot().topics.datasets.find((entry) => entry.page.datasetId === "education-schools")!;
      const entityIds = dataset.entities.filter((entity) => entity.entityType === "municipality").slice(0, 60).map((entity) => entity.entityId);
      const seriesIds = dataset.series.slice(0, 5).map((series) => series.seriesId);
      const result = await client.callTool({ name: "compare", arguments: {
        target: { dataset: "topic", datasetId: "education-schools", seriesIds, entityIds }, fromYear: 2015, toYear: 2025, measure: "value",
      } });
      const text = (result.content as { text: string }[])[0]!.text;
      expect(result.isError).toBe(true);
      expect(text).toContain("result_too_large");
      expect(text).toContain("https://fiscal.ge/downloads/data/topics/education-schools.csv");
      expect(text).not.toContain("manifest.json");
    } finally { await client.close(); }
  });

  it("keeps every tool name in the advertised set", () => {
    expect(TOOLS.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
  });
});
