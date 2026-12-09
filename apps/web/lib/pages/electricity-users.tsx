import { ElectricityUsers } from "../../components/energy-food/electricity-users";
import { ExplorerPage } from "../../components/explorer-shell/explorer-page";
import { PageHeader } from "../../components/shell/page-header";
import { JsonLd } from "../../components/seo/json-ld";
import { BreadcrumbJsonLd } from "../../components/seo/breadcrumb-json-ld";
import { packFacts } from "../data/packedFacts";
import { loadServedElectricityBuyersData, toClientElectricityBuyersData } from "../data/electricityBuyers/importElectricityBuyers";
import { ELECTRICITY_BUYERS_SECTIONS } from "../explorer/electricityBuyers";
import { electricityBuyersCoverage } from "../explorer/electricityBuyersState";
import { coverageLabel } from "../explorer/coverageLabel";
import { I18nProvider } from "../i18n/provider";
import { clientPresentation, getPresentation } from "../i18n/presentation.server";
import { getMessages } from "../i18n/messages.server";
import { message } from "../i18n/messages";
import { pageHref } from "../i18n/routes";
import type { Locale } from "../i18n/types";
import { loadSourcedWorkbookSources, type SourcedWorkbookPublicSource } from "../methodology/workbookSources";
import { fiscalMetadata } from "../seo/metadata";
import { explorerDatasetJsonLd } from "../seo/structuredData";
import { resolveSiteUrl } from "../siteUrl";
import { topicSection, ALL_DATA_PATH } from "../navigation/navTree";

const PATH = ELECTRICITY_BUYERS_SECTIONS[0].href;

export async function electricityUsersPageMetadata(locale: Locale) {
  const messages = await getMessages(locale, ["energyFood"]);
  return fiscalMetadata({ locale, path: PATH, title: message(messages, "energyFood.page.electricity-users.metaTitle"), description: message(messages, "energyFood.page.electricity-users.summary") });
}

/** The workbook cites ESCO's Georgian balance of each year shown, from the fiscal.ge source archive. */
async function electricityUsersSources(locale: Locale, facts: readonly { sourceId: string; year: number }[]): Promise<SourcedWorkbookPublicSource[]> {
  const used = [...new Set(facts.map(fact => fact.sourceId))];
  const archived = await loadSourcedWorkbookSources("energy-food", locale, row => used.includes(row.source_id));
  return used.map(sourceId => {
    const source = archived.find(row => row.sourceId === sourceId);
    if (!source) throw new Error(`Missing reviewed electricity buyers source ${sourceId}`);
    return { ...source, years: [...new Set(facts.filter(fact => fact.sourceId === sourceId).map(fact => fact.year))].sort((a, b) => a - b) };
  });
}

export async function renderElectricityUsersPage(locale: Locale) {
  const data = await loadServedElectricityBuyersData(), client = toClientElectricityBuyersData(data);
  const [presentation, sources] = await Promise.all([
    getPresentation(locale, ["energyFood", "main", "format", "workbook"], client.entities.map(entity => entity.id)),
    electricityUsersSources(locale, data.facts),
  ]);
  const { min: firstYear, max: lastYear } = electricityBuyersCoverage(client);
  const t = (key: string) => message(presentation.messages, `energyFood.${key}`);
  const title = t("page.electricity-users.title"), description = t("page.electricity-users.summary");
  const lastReviewedAt = data.facts.map(fact => fact.lastReviewedAt).sort().at(-1)!, origin = resolveSiteUrl();
  const crumbs = [{ label: message(presentation.messages, "common.home"), href: pageHref("/", locale) }, { label: message(presentation.messages, "common.data"), href: pageHref(ALL_DATA_PATH, locale) }, { label: t("title"), href: pageHref(topicSection("energy-food").href, locale) }, { label: title }];
  return <I18nProvider {...clientPresentation(presentation)}>
    <JsonLd testId="explorer-dataset-json-ld" data={explorerDatasetJsonLd({
      locale, origin, path: PATH, datasetId: "energy-food", name: title, description, firstYear, lastYear, dateModified: lastReviewedAt,
      variableMeasured: [t("latest.electricity-users")],
    })} />
    <BreadcrumbJsonLd items={[{ name: crumbs[0].label, path: pageHref("/", locale) }, { name: message(presentation.messages, "common.data"), path: pageHref(ALL_DATA_PATH, locale) }, { name: t("title"), path: pageHref(topicSection("energy-food").path, locale) }, { name: title, path: pageHref(PATH, locale) }]} />
    <ExplorerPage containerQueries={false}>
      <PageHeader locale={locale} messages={presentation.messages} crumbs={crumbs} coverage={coverageLabel(presentation.messages, locale, firstYear, lastYear, lastReviewedAt)} />
      <ElectricityUsers data={{ ...client, facts: packFacts(client.facts) }} sources={sources} lastReviewedAt={lastReviewedAt} siteOrigin={origin} />
    </ExplorerPage>
  </I18nProvider>;
}
