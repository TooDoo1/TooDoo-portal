import type {
  Business,
  BusinessAiImportMetadata,
  BusinessImportMetadata,
  BusinessSource,
} from "@/lib/api";

export function getBusinessOriginLabel(source?: BusinessSource): string {
  switch (source) {
    case "IMPORTED":
      return "Importerat";
    case "SELF_REGISTERED":
      return "Självregistrerat";
    default:
      return "Okänt ursprung";
  }
}

export function getBusinessClaimLabel(
  business: Pick<Business, "source" | "isClaimed"> & { hasManager?: boolean },
): string | null {
  if (typeof business.hasManager === "boolean") {
    return business.hasManager ? "Ägt" : "Ej ägt";
  }
  if (business.source !== "IMPORTED") return null;
  return business.isClaimed ? "Ägt" : "Ej ägt";
}

export function buildGoogleMapsUrl(business: Pick<Business, "latitude" | "longitude" | "address" | "city">): string | null {
  if (typeof business.latitude === "number" && typeof business.longitude === "number") {
    return `https://www.google.com/maps/search/?api=1&query=${business.latitude},${business.longitude}`;
  }
  const query = [business.address, business.city].filter(Boolean).join(", ");
  if (!query.trim()) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function getAiImportMetadata(
  metadata: BusinessImportMetadata | null | undefined,
): BusinessAiImportMetadata | null {
  const ai = metadata?.ai;
  if (!ai || typeof ai !== "object") return null;
  return ai;
}

export function hasGooglePlacesEnrichment(
  business: Pick<Business, "googlePlaceId" | "importMetadata">,
): boolean {
  if (business.googlePlaceId?.trim()) return true;
  const google = business.importMetadata?.google;
  if (google && typeof google.placeId === "string" && google.placeId.trim()) return true;
  return business.importMetadata?.scbImport?.placesEnriched === true;
}

export function hasScbBulkImport(metadata: BusinessImportMetadata | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  if (metadata.scbImport && typeof metadata.scbImport === "object") return true;
  return Boolean(metadata.scb);
}

export function formatScbImportActionLabel(
  metadata: BusinessImportMetadata | null | undefined,
): string | null {
  const action = metadata?.scbImport?.action;
  switch (action) {
    case "created":
      return "Skapad";
    case "updated":
      return "Uppdaterad";
    case "merged":
      return "Kopplad";
    default:
      return metadata?.linkedToExisting ? "Kopplad" : null;
  }
}

export const getScbImportActionLabel = formatScbImportActionLabel;

export function getScbImportOrgNrDisplay(
  metadata: BusinessImportMetadata | null | undefined,
): string | null {
  const stamp = metadata?.scbImport?.orgNr?.trim();
  if (stamp) {
    const digits = stamp.replace(/\D/g, "");
    if (digits.length === 10) return `${digits.slice(0, 6)}-${digits.slice(6)}`;
    return stamp;
  }
  const scb = metadata?.scb;
  if (scb && typeof scb === "object" && !Array.isArray(scb)) {
    const raw = (scb as Record<string, unknown>).orgNr;
    if (typeof raw === "string" && raw.trim()) {
      const digits = raw.replace(/\D/g, "");
      if (digits.length === 10) return `${digits.slice(0, 6)}-${digits.slice(6)}`;
      return raw.trim();
    }
  }
  return null;
}

export function formatScbImportHandledAt(
  metadata: BusinessImportMetadata | null | undefined,
): string | null {
  return formatImportedAt(metadata?.scbImport?.handledAt ?? metadata?.importedAt ?? metadata?.linkedAt);
}

export function isAiFlaggedImport(metadata: BusinessImportMetadata | null | undefined): boolean {
  return getAiImportMetadata(metadata)?.gate?.action === "flag";
}

export function getConfidenceGateDecision(
  metadata: BusinessImportMetadata | null | undefined,
): "auto_approve" | "review" | null {
  const decision = getAiImportMetadata(metadata)?.confidenceGate?.decision;
  if (decision === "auto_approve" || decision === "review") return decision;
  return null;
}

export function isAutoApprovedImport(
  business: Pick<Business, "source" | "importMetadata">,
): boolean {
  return (
    business.source === "IMPORTED" &&
    getConfidenceGateDecision(business.importMetadata) === "auto_approve"
  );
}

const REGISTRY_TAG_LABELS: Record<string, string> = {
  "org-nr-saknas": "Org.nr saknas",
  "org-nr-ej-i-scb": "Org.nr ej i SCB",
  "fel-org-nr": "Fel org.nr",
  "org-nr-osaker": "Osäker org.nr",
  "cfar-matchad": "CFAR matchad",
  "cfar-ej-matchad": "CFAR ej matchad",
  "scb-ej-tillganglig": "SCB ej tillgänglig",
};

export function getRegistryTagLabel(tag: string): string {
  return REGISTRY_TAG_LABELS[tag] ?? tag;
}

export function getRegistryTags(metadata: BusinessImportMetadata | null | undefined): string[] {
  const ai = getAiImportMetadata(metadata);
  const fromRegistry = ai?.registry?.tags ?? [];
  const fromSearch = ai?.searchMetadata?.tags ?? [];
  const merged = [...fromRegistry, ...fromSearch].filter(
    (tag): tag is string => Boolean(tag?.trim()),
  );
  return [...new Set(merged.filter((tag) => tag in REGISTRY_TAG_LABELS))];
}

export function formatRegistryStatus(status: string | null | undefined): string | null {
  switch (status) {
    case "verified":
      return "Verifierad";
    case "cfar_matched":
      return "CFAR matchad";
    case "missing_org_nr":
      return "Org.nr saknas";
    case "org_nr_not_in_scb":
      return "Org.nr ej i SCB";
    case "org_nr_mismatch":
      return "Fel org.nr";
    case "org_nr_uncertain":
      return "Osäker org.nr";
    case "cfar_unmatched":
      return "CFAR ej matchad";
    case "scb_unavailable":
      return "SCB ej tillgänglig";
    default:
      return status?.trim() || null;
  }
}

export function formatImportConfidence(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${Math.round(value * 100)}%`;
}

/**
 * Prefer confidence-gate score, then import-quality score, then search confidence.
 * Returns 0–1, or null when unknown.
 */
export function getImportConfidenceScore(
  metadata: BusinessImportMetadata | null | undefined,
): number | null {
  const ai = getAiImportMetadata(metadata);
  const candidates = [
    ai?.confidenceGate?.score,
    ai?.importQuality?.score,
    ai?.searchMetadata?.confidence,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return Math.min(1, Math.max(0, value));
    }
  }
  return null;
}

/** Best timestamp for "when was this import last touched" (ISO string or null). */
export function getImportActivityAt(
  business: Pick<Business, "createdAt" | "updatedAt" | "importMetadata">,
): string | null {
  const metadata = business.importMetadata;
  const ai = getAiImportMetadata(metadata);
  const candidates = [
    metadata?.scbImport?.handledAt,
    metadata?.importedAt,
    metadata?.linkedAt,
    ai?.confidenceGate?.evaluatedAt,
    ai?.importQuality?.evaluatedAt,
    business.updatedAt,
    business.createdAt,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim() && !Number.isNaN(Date.parse(value))) {
      return value;
    }
  }
  return null;
}

export function getImportActivityMs(
  business: Pick<Business, "createdAt" | "updatedAt" | "importMetadata">,
): number {
  const iso = getImportActivityAt(business);
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function formatAiEntityType(value: string | null | undefined): string | null {
  switch (value) {
    case "commercial":
      return "Kommersiell";
    case "municipalPublic":
      return "Kommunal / publik";
    default:
      return value?.trim() || null;
  }
}

export function formatAiClaimPath(value: string | null | undefined): string | null {
  switch (value) {
    case "in_app":
      return "I appen";
    case "email":
      return "Via e-post till TooDoo";
    default:
      return value?.trim() || null;
  }
}

export function formatAiPriceLevel(value: string | null | undefined): string | null {
  switch (value) {
    case "budget":
      return "Budget";
    case "mid":
      return "Mellan";
    case "premium":
      return "Premium";
    default:
      return value?.trim() || null;
  }
}

export function formatAiOutletsEstimate(value: string | null | undefined): string | null {
  switch (value) {
    case "1":
      return "1 i staden";
    case "2+":
      return "2+ i staden";
    case "unknown":
      return "Okänt";
    default:
      return value?.trim() || null;
  }
}

export function formatImportedAt(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("sv-SE", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
