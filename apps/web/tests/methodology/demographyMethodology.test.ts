import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnglishCatalogue } from "../../lib/i18n/catalogue.server";
import { validateMethodologyTranslation } from "../../lib/i18n/methodology";
import { getMethodologyContent, LIVE_METHODOLOGY_IDS } from "../../lib/methodology/catalog";
import { METHODOLOGY_TRANSLATION_REVIEWED_AT } from "../../lib/methodology/content/en/revisions";
import { projectPublicSources } from "../../lib/methodology/publicSources";
import { loadReviewedSourceManifest } from "../../lib/methodology/sourceManifest";

const root = path.resolve(process.cwd(), "../..");

describe("demography methodology", () => {
  it("is a live dataset with a valid Georgian-to-English translation", () => {
    expect(LIVE_METHODOLOGY_IDS.at(-1)).toBe("demography");
    expect(validateMethodologyTranslation(
      getMethodologyContent("demography", "ka"),
      getMethodologyContent("demography", "en"),
      METHODOLOGY_TRANSLATION_REVIEWED_AT.demography,
    )).toEqual([]);
  });

  it("states its scope, Geostat's revision after the 2024 census and the area convention in plain words, in both languages", () => {
    for (const locale of ["ka", "en"] as const) {
      const content = getMethodologyContent("demography", locale);
      const prose = [content.summary, content.disclosure, ...content.sections.flatMap((section) => section.paragraphs)].join(" ");
      expect(prose).toContain("2004–2026");
      expect(prose).toContain("504.24");
      expect(prose).toMatch(locale === "en" ? /revised the population of 2016–2024/ : /2016–2024 წლების მოსახლეობა გადახედა/);
      expect(prose).toMatch(locale === "en" ? /occupied territories/i : /ოკუპირებული ტერიტორიები/);
    }
  });

  it("names the two bases in the exact English words the page shows", () => {
    const content = getMethodologyContent("demography", "en");
    const prose = [content.summary, content.disclosure, ...content.sections.flatMap((section) => section.paragraphs)].join(" ");
    for (const phrase of ["re-estimated in 2018", "based on the 2014 and 2024 censuses"]) {
      expect(prose, phrase).toContain(phrase);
    }
  });

  it("archives exactly the twenty Geostat originals it serves, with their recorded hashes", async () => {
    const rows = await loadReviewedSourceManifest(root, "demography");
    expect(rows.map((row) => [row.source_id, row.byte_size, row.sha256])).toEqual([
      ["source.geostat_demography_density", 13_600, "ed7bcff7d849f9ca4db7817f1307759c1b3dbdc70665de2262a95db65482ffed"],
      ["source.geostat_demography_population_age_sex", 29_856, "ba871983d77d2f6bd5cec8240856e4c71f89d8efe5afea8f096081315ee2ce47"],
      ["source.geostat_municipal_population", 34_538, "6987eede051a0a3b28ec7dc69890c2b1eb0a6759018c8152262c335b38947e26"],
      ["source.geostat_demography_births", 26_206, "b8b2b0c352aa1e787925e896773b40aa7181d7b2c83bb05c9a1646c7f798a58d"],
      ["source.geostat_demography_crude_birth_rate", 10_484, "c8db1854c0c706e8a4f4734a0ca1569f828a532df485c5e6d2d62159ce2d6ae0"],
      ["source.geostat_demography_crude_death_rate", 10_450, "76c649d40c8f66fa4cad87c92c7e2217402bfbb4f80293b8801c62b2bb179bb6"],
      ["source.geostat_demography_deaths", 25_857, "e3f63ef59c1dc81973d38077b062ddc7d63fb4c77650358f7a5295ebeb911a5f"],
      ["source.geostat_demography_divorces", 25_697, "62d4c28949048205d1cbe06f1242b8745e45888a0e52c85e751b02080faeaca5"],
      ["source.geostat_demography_fertility", 12_284, "9c1711349936ddd6f3ff127e14dfc6050864d481e7267dca1e1b177bc6ea8f50"],
      ["source.geostat_demography_infant_mortality", 11_517, "ca9e127b04eeef4be4af0038ffc4605ed11fddddb14b38f7b432e5a6753160d1"],
      ["source.geostat_demography_life_expectancy", 11_512, "14e627296e2bea10e93299bd1f02dac4a3245c8a78d172781489275c34c040a2"],
      ["source.geostat_demography_marriage_duration", 10_795, "a1fed7dd3880fb0a5f5cbafb71a9779a12ba18a2d7e15060d95959e7284f8255"],
      ["source.geostat_demography_marriages", 27_775, "97bcacae08ab6ecf440e6e47700d50e3bebefcc754e374ead9931ecf9e1ba1ca"],
      ["source.geostat_demography_mean_age_divorced", 12_053, "85f9546a3b2cc5095b232489442a374fc1009941c2ab7f2c4dbaff8752b02424"],
      ["source.geostat_demography_mean_age_spouses", 11_737, "bfb10b773b1bb46fde8144462c5d57ef336b430e16c66559e23d496ec49a8d5b"],
      ["source.geostat_demography_migration_citizenship", 26_060, "8d50172e140b562542b30c28dc00143f5d048a08f05a5e92ec772fe4152df632"],
      ["source.geostat_demography_natural_increase", 26_528, "db4c2d808f17936de45cf5b8be6eb2f7c267c9b09ce7a182f873c3fd4591417e"],
      ["source.geostat_demography_net_migration", 11_590, "730c66aa3b33b430851b3b01c3763029e0371f30911cb30c10051e5caa8ea7f9"],
      ["source.geostat_demography_population_mid_year", 35_334, "86560774aa49637d73feae9e3dd06f5e8e10181eeef4a1d7261de24ff30ea670"],
      ["source.geostat_census2024_population_by_age_settlement", 111_570, "691329dbd890070a888234f2f182496e4132f67948879675a188584c5e34dec7"],
    ]);
    expect(rows.every((row) => row.downloadHref.startsWith("/downloads/methodology/demography/files/"))).toBe(true);
    expect(rows.map((row) => [row.years[0], row.years.at(-1)])).toEqual([[2014, 2026], [2004, 2026], [2004, 2026], ...Array(4).fill([2014, 2025]), [1994, 2025], ...Array(3).fill([2014, 2025]), ...Array(4).fill([1994, 2025]), [2012, 2025], [2014, 2025], [2012, 2025], [1994, 2025], [2024, 2024]]);
  });

  it("keeps the UTF-8 BOM on its Georgian archive manifest, as AGENTS.md requires of Georgian methodology manifests", async () => {
    const file = "data/methodology/source-archives/demography.csv";
    const bytes = await readFile(path.join(root, file));
    expect([...bytes.subarray(0, 3)], `${file} must start with the UTF-8 BOM bytes EF BB BF`).toEqual([0xef, 0xbb, 0xbf]);
  });

  it("has an English title for each archived source", async () => {
    const [catalogue, rows] = await Promise.all([loadEnglishCatalogue(root), loadReviewedSourceManifest(root, "demography")]);
    expect(projectPublicSources(rows, "en", catalogue.documents).map((row) => row.title)).toEqual([
      "Density by regions (number of population per 1 sq.km)",
      "Population as of 1 January by 5-year age groups and sex",
      "Population as of 1 January by regions and self-governed units",
      "Number of live births by regions and self-governed units",
      "Crude birth rate (Live births per 1 000 population)",
      "Crude death rate (death per 1 000 population)",
      "Number of deaths by regions and self-governed units",
      "Number of registered divorces by regions and self-governed units",
      "Age specific fertility rates and total fertility rate (TFR)",
      "Infant mortality rate by sex (infant deaths per 1,000 live births)",
      "Life expectancy at births by sex",
      "Average duration of marriage (years)",
      "Number of registered marriages by regions and self-governed units",
      "Mean age of divorced people by order of marriages and sex",
      "Mean age of spouses by order of marriages and sex",
      "Number of immigrants and emigrants by sex and citizenship",
      "Natural increase by regions and self-governed units",
      "Net migration (number and rate)",
      "Mid-year population by self-governed units",
      "Population by regions, self-governed units, 5-year age groups, urban-rural settlements and sex (as of November 14, 2024)",
    ]);
  });
});
