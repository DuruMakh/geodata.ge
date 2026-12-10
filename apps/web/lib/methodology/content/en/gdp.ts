import type { MethodologyContent } from "../../types";
export const GDP_METHODOLOGY_CONTENT: MethodologyContent = {
  id: "gdp",
  slug: "gdp",
  title: "GDP overview",
  summary: "Georgia’s annual GDP, real growth and nominal GDP per person.",
  reviewedAt: "2026-09-11",
  archiveManifestId: "gdp",
  coverageSource: {
    kind: "archive",
  },
  canonicalDocuments: ["docs/data-methodology/gdp-overview.md"],
  disclosure: "Official published figures: real GDP (constant 2015 US dollars) and real growth from the World Bank; nominal GDP and GDP per person, in lari and US dollars, from Geostat. Fiscal.ge does not splice or rebase real GDP. Nominal GDP joins Geostat’s SNA 1993 series (through 2009) and its SNA 2008 series (from 2010) as Geostat published them; the US dollar and per-person figures are Geostat’s published cells, not a new conversion.",
  keyFacts: [
    {
      label: "Coverage",
      valueKind: "coverage",
    },
    {
      label: "Frequency",
      valueKind: "frequency",
      value: "Annual",
    },
    {
      label: "Unit",
      valueKind: "unit",
      value: "GEL / USD / %",
    },
  ],
  sections: [
    {
      id: "scope",
      kind: "scope",
      title: "Coverage and measures",
      paragraphs: [
        "Real GDP: 1960–2025 (constant 2015 USD). Annual real growth: 1961–2025. Nominal GDP and GDP per person: 1996–2025 (GEL and USD).",
        "Economic output per person; not average income.",
      ],
    },
    {
      id: "sources",
      kind: "sources",
      title: "Methodology and sources",
      paragraphs: [
        "World Bank published annual series. Early historical reconstruction details are not specified in the source metadata.",
        "Geostat. SNA 1993 through 2009; SNA 2008 from 2010. Geostat finalised 2025 in its revision of 13 November 2026.",
        "Original observations are preserved; there is no source splicing or custom rebasing of real GDP. Nominal values use the currencies published by Geostat.",
      ],
    },
    {
      id: "limitations",
      kind: "limitations",
      title: "Limitations",
      paragraphs: [
        "Geostat revised and finalised 2025 on 13 November 2026; the next revision is announced for 15 November 2027. USD values at current prices also reflect exchange-rate movements.",
      ],
    },
    {
      id: "archive",
      kind: "archive",
      title: "Original sources",
      paragraphs: [
        "Untouched World Bank JSON responses and Geostat Excel workbooks are available below.",
      ],
    },
  ],
  decisions: [],
  technicalAppendix: [],
  showTechnicalAppendix: false,
};
