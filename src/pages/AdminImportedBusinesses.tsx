import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpDown, Check, X, Search, Filter, Eye, Download, Pencil, MapPin, Globe, Sparkles, Loader } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CompanyAvatar } from "@/components/CompanyAvatar";
import { StatusBadge } from "@/components/StatusBadge";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CompanyDetailsDialog } from "@/components/CompanyDetailsDialog";
import { BusinessImportBadges } from "@/components/BusinessImportBadges";
import { refreshAdminPendingCounts } from "@/lib/adminPendingCounts";
import { hasAdminAccess } from "@/lib/adminAccess";
import { getBusinessCategoryNames, getBusinessDisplayCategoryNames, getPrimaryCategoryName, matchesCategoryName } from "@/lib/businessCategories";
import {
  compareBusinessName,
  IMPORTED_BUSINESS_SORT_OPTIONS,
  type ImportedBusinessSort,
} from "@/lib/sortBusinesses";
import {
  formatImportConfidence,
  formatImportedAt,
  formatScbImportHandledAt,
  getImportActivityAt,
  getImportActivityMs,
  getImportConfidenceScore,
  getAiImportMetadata,
  hasGooglePlacesEnrichment,
  hasScbBulkImport,
  isAiFlaggedImport,
} from "@/lib/businessImport";
import {
  enrichBusinessAi,
  enrichBusinessGoogle,
  listBusinesses,
  listCategories,
  normalizeOrgNumber,
  updateBusiness,
  updateBusinessStatus,
  ApiError,
  formatApprovedDuplicateError,
  type Business,
  type BusinessImportMetadata,
  type BusinessSource,
} from "@/lib/api";
import { buildDuplicateGroups, formatDuplicateWarning, getDuplicatePeers } from "@/lib/businessDuplicates";
import { useRealtime } from "@/hooks/useRealtime";
import { CategoryBadges } from "@/components/CategoryBadges";
import { AdminStartImportPanel } from "@/components/AdminStartImportPanel";
import { AdminSpecificImportPanel } from "@/components/AdminSpecificImportPanel";
import { toast } from "sonner";

type ActionType = "approve" | "deny";
type QualityFilter = "all" | "high_confidence" | "flagged" | "missing_score" | "scb_import";

type ImportedCompany = {
  id: string;
  name: string;
  address: string;
  city: string;
  categoryNames: string[];
  displayCategoryNames: string[];
  category: string;
  orgNr?: string | null;
  cfarNr?: string | null;
  sniCode?: string | null;
  description?: string;
  source: BusinessSource;
  importMetadata?: BusinessImportMetadata | null;
  googlePlaceId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  importedAt?: string;
  imageUrl?: string | null;
};

const HIGH_CONFIDENCE_THRESHOLD = 0.8;
const IMPORTED_FILTERS_STORAGE_KEY = "toodoo.admin.imported.filters";

const QUALITY_FILTER_VALUES = new Set<QualityFilter>([
  "all",
  "high_confidence",
  "flagged",
  "missing_score",
  "scb_import",
]);

const SORT_VALUES = new Set<ImportedBusinessSort>(
  IMPORTED_BUSINESS_SORT_OPTIONS.map((option) => option.value),
);

type StoredImportedFilters = {
  search: string;
  category: string;
  city: string;
  sortBy: ImportedBusinessSort;
  qualityFilter: QualityFilter;
};

function readStoredImportedFilters(): StoredImportedFilters {
  const defaults: StoredImportedFilters = {
    search: "",
    category: "Alla",
    city: "Alla",
    sortBy: "confidence_desc",
    qualityFilter: "all",
  };
  try {
    const raw = sessionStorage.getItem(IMPORTED_FILTERS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<StoredImportedFilters>;
    return {
      search: typeof parsed.search === "string" ? parsed.search : defaults.search,
      category: typeof parsed.category === "string" && parsed.category.trim() ? parsed.category : defaults.category,
      city: typeof parsed.city === "string" && parsed.city.trim() ? parsed.city : defaults.city,
      sortBy:
        typeof parsed.sortBy === "string" && SORT_VALUES.has(parsed.sortBy as ImportedBusinessSort)
          ? (parsed.sortBy as ImportedBusinessSort)
          : defaults.sortBy,
      qualityFilter:
        typeof parsed.qualityFilter === "string" &&
        QUALITY_FILTER_VALUES.has(parsed.qualityFilter as QualityFilter)
          ? (parsed.qualityFilter as QualityFilter)
          : defaults.qualityFilter,
    };
  } catch {
    return defaults;
  }
}

function confidenceBadgeClass(score: number | null): string {
  if (score == null) return "border-border bg-muted/40 text-muted-foreground";
  if (score >= HIGH_CONFIDENCE_THRESHOLD) return "border-success/40 bg-success/10 text-success";
  if (score >= 0.55) return "border-amber-500/40 bg-amber-500/10 text-amber-700";
  return "border-destructive/30 bg-destructive/10 text-destructive";
}

export default function AdminImportedBusinesses() {
  const navigate = useNavigate();
  const [companies, setCompanies] = useState<ImportedCompany[]>([]);
  const [categories, setCategories] = useState<string[]>(["Alla"]);
  const [storedFilters] = useState(readStoredImportedFilters);
  const [search, setSearch] = useState(storedFilters.search);
  const [category, setCategory] = useState(storedFilters.category);
  const [city, setCity] = useState(storedFilters.city);
  const [sortBy, setSortBy] = useState<ImportedBusinessSort>(storedFilters.sortBy);
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>(storedFilters.qualityFilter);
  const [savingOrgNrId, setSavingOrgNrId] = useState<string | null>(null);
  const [enriching, setEnriching] = useState<{ id: string; kind: "google" | "ai" } | null>(null);
  const [dialogState, setDialogState] = useState<{ company: ImportedCompany; action: ActionType } | null>(null);
  const [detailTarget, setDetailTarget] = useState<ImportedCompany | null>(null);

  useEffect(() => {
    const next: StoredImportedFilters = { search, category, city, sortBy, qualityFilter };
    try {
      sessionStorage.setItem(IMPORTED_FILTERS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota / private mode */
    }
  }, [search, category, city, sortBy, qualityFilter]);

  const load = useCallback(async () => {
    try {
      const [businessRows, categoryRows] = await Promise.all([
        listBusinesses("PENDING", true, undefined, "IMPORTED"),
        listCategories(),
      ]);

      setCompanies(
        businessRows.map((business) => ({
          id: business.id,
          name: business.name,
          address: business.address,
          city: business.city,
          categoryNames: getBusinessCategoryNames(business),
          displayCategoryNames: getBusinessDisplayCategoryNames(business),
          category: getPrimaryCategoryName(business),
          orgNr: business.orgNr,
          cfarNr: business.cfarNr,
          sniCode: business.sniCode,
          description: business.description,
          source: business.source ?? "IMPORTED",
          importMetadata: business.importMetadata,
          googlePlaceId: business.googlePlaceId,
          createdAt: business.createdAt,
          updatedAt: business.updatedAt,
          importedAt:
            getImportActivityAt(business) ?? business.createdAt ?? new Date().toISOString(),
          imageUrl:
            business.imageUrl?.trim() ||
            business.imageAsset?.publicUrl?.trim() ||
            business.imageAsset?.url?.trim() ||
            (business as Business & { image?: { publicUrl?: string } }).image?.publicUrl?.trim() ||
            null,
        })),
      );
      setCategories(["Alla", ...categoryRows.map((row) => row.name)]);
    } catch {
      setCompanies([]);
      setCategories(["Alla"]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime((event) => {
    if (event.type === "business.updated") {
      void load();
      refreshAdminPendingCounts();
    }
  });

  const duplicateGroups = useMemo(() => buildDuplicateGroups(companies), [companies]);

  const cityOptions = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const company of companies) {
      const trimmed = company.city?.trim();
      if (!trimmed) continue;
      const key = trimmed.toLocaleLowerCase("sv-SE");
      if (!byKey.has(key)) byKey.set(key, trimmed);
    }
    return [...byKey.values()].sort((left, right) => left.localeCompare(right, "sv"));
  }, [companies]);

  useEffect(() => {
    if (city === "Alla") return;
    const stillExists = cityOptions.some(
      (option) => option.localeCompare(city, "sv", { sensitivity: "base" }) === 0,
    );
    if (!stillExists) setCity("Alla");
  }, [city, cityOptions]);

  useEffect(() => {
    if (category === "Alla") return;
    if (!categories.includes(category)) setCategory("Alla");
  }, [category, categories]);

  const filtered = useMemo(() => {
    const rows = companies.filter((company) => {
      const haystack = [
        company.name,
        company.address,
        company.city,
        company.orgNr ?? "",
        company.cfarNr ?? "",
        company.sniCode ?? "",
      ]
        .join(" ")
        .toLowerCase();
      const matchSearch = haystack.includes(search.toLowerCase());
      const matchCategory = category === "Alla" || matchesCategoryName(company.categoryNames, category);
      const matchCity =
        city === "Alla" ||
        company.city.trim().localeCompare(city, "sv", { sensitivity: "base" }) === 0;
      const score = getImportConfidenceScore(company.importMetadata);
      const flagged = isAiFlaggedImport(company.importMetadata);
      const matchQuality =
        qualityFilter === "all" ||
        (qualityFilter === "high_confidence" && score != null && score >= HIGH_CONFIDENCE_THRESHOLD) ||
        (qualityFilter === "flagged" && flagged) ||
        (qualityFilter === "missing_score" && score == null) ||
        (qualityFilter === "scb_import" && hasScbBulkImport(company.importMetadata));
      return matchSearch && matchCategory && matchCity && matchQuality;
    });

    rows.sort((left, right) => {
      switch (sortBy) {
        case "confidence_desc":
        case "confidence_asc": {
          const leftScore = getImportConfidenceScore(left.importMetadata);
          const rightScore = getImportConfidenceScore(right.importMetadata);
          const leftValue = leftScore ?? -1;
          const rightValue = rightScore ?? -1;
          const diff =
            sortBy === "confidence_desc" ? rightValue - leftValue : leftValue - rightValue;
          if (diff !== 0) return diff;
          return compareBusinessName(left, right);
        }
        case "newest":
        case "oldest": {
          const leftMs = getImportActivityMs(left);
          const rightMs = getImportActivityMs(right);
          const diff = sortBy === "newest" ? rightMs - leftMs : leftMs - rightMs;
          if (diff !== 0) return diff;
          return compareBusinessName(left, right);
        }
        case "name_desc":
          return compareBusinessName(right, left);
        case "name_asc":
          return compareBusinessName(left, right);
        default: {
          const _exhaustive: never = sortBy;
          return _exhaustive;
        }
      }
    });

    return rows;
  }, [companies, search, category, city, sortBy, qualityFilter]);

  const hasActiveFilters =
    Boolean(search) || category !== "Alla" || city !== "Alla" || qualityFilter !== "all";

  const handleAction = async () => {
    if (!dialogState) return;
    const { company, action } = dialogState;

    try {
      const isAdmin = await hasAdminAccess();
      if (!isAdmin) {
        toast.error("Saknar admin-behörighet. Du kan inte uppdatera företagsstatus.");
        setDialogState(null);
        return;
      }

      await updateBusinessStatus(company.id, action === "approve" ? "APPROVED" : "REJECTED");
      setCompanies((prev) => prev.filter((c) => c.id !== company.id));
      refreshAdminPendingCounts();

      if (action === "approve") {
        toast.success(`${company.name} är godkänt och synligt i appen.`);
      } else {
        toast.success(`${company.name} har nekats.`);
      }
    } catch (error) {
      const message =
        error instanceof ApiError && error.duplicates?.length
          ? formatApprovedDuplicateError(error)
          : error instanceof Error
            ? error.message
            : "Kunde inte uppdatera företagsstatus.";
      toast.error(message);
    }

    setDialogState(null);
  };

  const handleOrgNrChange = (companyId: string, value: string) => {
    setCompanies((prev) =>
      prev.map((company) => (company.id === companyId ? { ...company, orgNr: value } : company)),
    );
    setDetailTarget((prev) => (prev?.id === companyId ? { ...prev, orgNr: value } : prev));
  };

  const handleSaveOrgNr = async (company: ImportedCompany) => {
    setSavingOrgNrId(company.id);
    try {
      const updated = await updateBusiness(company.id, {
        orgNr: company.orgNr?.trim() ? normalizeOrgNumber(company.orgNr) : null,
      });
      setCompanies((prev) =>
        prev.map((item) =>
          item.id === company.id ? { ...item, orgNr: updated.orgNr ?? null } : item,
        ),
      );
      setDetailTarget((prev) =>
        prev?.id === company.id ? { ...prev, orgNr: updated.orgNr ?? null } : prev,
      );
      toast.success("Org.nr uppdaterat.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Kunde inte uppdatera org.nr.";
      toast.error(message);
    } finally {
      setSavingOrgNrId(null);
    }
  };

  const applyEnrichedBusiness = (business: Business) => {
    setCompanies((prev) =>
      prev.map((item) =>
        item.id === business.id
          ? {
              ...item,
              name: business.name,
              address: business.address,
              city: business.city,
              description: business.description,
              importMetadata: business.importMetadata,
              googlePlaceId: business.googlePlaceId,
              orgNr: business.orgNr ?? item.orgNr,
              cfarNr: business.cfarNr ?? item.cfarNr,
              imageUrl:
                business.imageUrl?.trim() ||
                business.imageAsset?.publicUrl?.trim() ||
                item.imageUrl,
            }
          : item,
      ),
    );
  };

  const handleForceEnrich = async (company: ImportedCompany, kind: "google" | "ai") => {
    setEnriching({ id: company.id, kind });
    try {
      const result =
        kind === "google" ? await enrichBusinessGoogle(company.id) : await enrichBusinessAi(company.id);
      if (result.business) applyEnrichedBusiness(result.business);
      if (result.skipped) {
        toast.message(
          kind === "google" ? "Google är redan kört för det här företaget." : "AI är redan kört för det här företaget.",
        );
        return;
      }
      if (kind === "google" && result.googleResult && result.googleResult !== "matched") {
        toast.error(
          result.googleResult === "below-threshold" || result.googleResult === "no-results"
            ? "Google hittade ingen tillräckligt bra träff."
            : "Google-berikning misslyckades.",
        );
        return;
      }
      toast.success(kind === "google" ? "Google-berikning klar." : "AI-berikning klar.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Kunde inte köra berikning.";
      toast.error(message);
    } finally {
      setEnriching(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground tracking-tight">Importerade företag</h1>
        <p className="text-muted-foreground mt-1">
          Granska importkön. Sortera efter confidence eller datum för att snabbt hitta rader redo att godkännas.
        </p>
      </div>

      <AdminStartImportPanel
        onCompleted={() => {
          void load();
          refreshAdminPendingCounts();
        }}
      />

      <AdminSpecificImportPanel
        onCompleted={() => {
          void load();
          refreshAdminPendingCounts();
        }}
      />

      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Sök namn, ort, org.nr, CFAR..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 bg-card border-border text-foreground placeholder:text-muted-foreground"
          />
        </div>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-full lg:w-[180px] bg-card border-border text-foreground">
            <Filter className="mr-2 h-4 w-4 text-muted-foreground" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-popover border-border">
            {categories.map((cat) => (
              <SelectItem key={cat} value={cat}>
                {cat}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={city} onValueChange={setCity}>
          <SelectTrigger className="w-full lg:w-[180px] bg-card border-border text-foreground">
            <MapPin className="mr-2 h-4 w-4 text-muted-foreground" />
            <SelectValue placeholder="Ort" />
          </SelectTrigger>
          <SelectContent className="bg-popover border-border">
            <SelectItem value="Alla">Alla orter</SelectItem>
            {cityOptions.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sortBy} onValueChange={(value) => setSortBy(value as ImportedBusinessSort)}>
          <SelectTrigger className="w-full lg:w-[220px] bg-card border-border text-foreground">
            <ArrowUpDown className="mr-2 h-4 w-4 text-muted-foreground" />
            <SelectValue placeholder="Sortering" />
          </SelectTrigger>
          <SelectContent className="bg-popover border-border">
            {IMPORTED_BUSINESS_SORT_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={qualityFilter} onValueChange={(value) => setQualityFilter(value as QualityFilter)}>
          <SelectTrigger className="w-full lg:w-[200px] bg-card border-border text-foreground">
            <SelectValue placeholder="Kvalitet" />
          </SelectTrigger>
          <SelectContent className="bg-popover border-border">
            <SelectItem value="all">Alla i kön</SelectItem>
            <SelectItem value="high_confidence">Hög confidence (≥80%)</SelectItem>
            <SelectItem value="flagged">AI-flaggade</SelectItem>
            <SelectItem value="missing_score">Saknar score</SelectItem>
            <SelectItem value="scb_import">SCB bulk-import</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {filtered.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Visar {filtered.length} av {companies.length} väntande importer
        </p>
      ) : null}

      {filtered.length === 0 ? (
        <Card className="bg-card border-border">
          <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <Download className="h-12 w-12 mb-4 opacity-40" />
            <p className="text-lg font-medium">
              {hasActiveFilters ? "Inga importerade företag hittades" : "Inga väntande importer"}
            </p>
            <p className="text-sm text-center max-w-md">
              {hasActiveFilters
                ? "Försök ändra sortering eller filter"
                : "Starta en import ovan, eller vänta på schemalagd körning."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {filtered.map((company) => {
            const duplicatePeers = getDuplicatePeers(company, duplicateGroups);
            const confidence = getImportConfidenceScore(company.importMetadata);
            const confidenceLabel = formatImportConfidence(confidence);
            const activityLabel = formatImportedAt(company.importedAt);
            const scbHandledLabel = formatScbImportHandledAt(company.importMetadata);
            return (
            <Card key={company.id} className="card-hover bg-card border-border">
              <CardContent className="p-5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1">
                    <CompanyAvatar name={company.name} imageUrl={company.imageUrl} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold text-foreground">{company.name}</p>
                        <StatusBadge status="pending" />
                        {confidenceLabel ? (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs font-medium ${confidenceBadgeClass(confidence)}`}
                          >
                            Confidence {confidenceLabel}
                          </span>
                        ) : (
                          <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            Ingen score
                          </span>
                        )}
                        {duplicatePeers.length > 0 ? (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700">
                            Dubblett ({duplicatePeers.length + 1})
                          </span>
                        ) : null}
                        <CategoryBadges names={company.displayCategoryNames} />
                        <BusinessImportBadges business={company} />
                        {!hasGooglePlacesEnrichment(company) ? (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-500/20 disabled:opacity-50"
                            disabled={enriching?.id === company.id}
                            onClick={() => void handleForceEnrich(company, "google")}
                          >
                            {enriching?.id === company.id && enriching.kind === "google" ? (
                              <Loader className="h-3 w-3 animate-spin" />
                            ) : (
                              <Globe className="h-3 w-3" />
                            )}
                            Google
                          </button>
                        ) : null}
                        {!getAiImportMetadata(company.importMetadata) ? (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-800 hover:bg-violet-500/20 disabled:opacity-50"
                            disabled={enriching?.id === company.id}
                            onClick={() => void handleForceEnrich(company, "ai")}
                          >
                            {enriching?.id === company.id && enriching.kind === "ai" ? (
                              <Loader className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            AI
                          </button>
                        ) : null}
                      </div>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {[company.address, company.city].filter(Boolean).join(", ")}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        {company.orgNr ? <span>Org.nr: {company.orgNr}</span> : null}
                        {company.cfarNr ? <span>CFAR: {company.cfarNr}</span> : null}
                        {company.sniCode ? <span>SNI: {company.sniCode}</span> : null}
                      </div>
                      <div className="mt-3 flex flex-col gap-2 sm:max-w-sm">
                        <label className="text-xs font-medium text-foreground" htmlFor={`orgnr-${company.id}`}>
                          Org.nr
                        </label>
                        <div className="flex gap-2">
                          <Input
                            id={`orgnr-${company.id}`}
                            value={company.orgNr ?? ""}
                            onChange={(e) => handleOrgNrChange(company.id, e.target.value)}
                            placeholder="556012-5790"
                            className="h-8"
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 border-border"
                            disabled={savingOrgNrId === company.id}
                            onClick={() => void handleSaveOrgNr(company)}
                          >
                            Spara
                          </Button>
                        </div>
                      </div>
                      {company.description ? (
                        <p className="text-sm text-foreground/70 mt-2 leading-relaxed">{company.description}</p>
                      ) : null}
                      <p className="text-xs text-muted-foreground mt-2">
                        {activityLabel ? `Senast uppdaterad: ${activityLabel}` : null}
                        {scbHandledLabel ? ` · SCB-import: ${scbHandledLabel}` : null}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 sm:flex-col sm:min-w-[110px]">
                    <Button
                      size="sm"
                      className="flex-1 sm:flex-none bg-accent hover:bg-accent/90 text-accent-foreground"
                      onClick={() => setDetailTarget(company)}
                    >
                      <Eye className="mr-1.5 h-3.5 w-3.5" />
                      Visa detaljer
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1 sm:flex-none border-border"
                      onClick={() => navigate(`/companies/${company.id}/edit?from=imported`)}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Redigera
                    </Button>
                    <Button
                      size="sm"
                      className="flex-1 sm:flex-none bg-success hover:bg-success/90 text-success-foreground"
                      onClick={() => setDialogState({ company, action: "approve" })}
                    >
                      <Check className="mr-1.5 h-3.5 w-3.5" />
                      Godkänn
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1 sm:flex-none border-[#ff3b30] bg-[#ff3b30] text-white hover:bg-[#e5362c] hover:border-[#e5362c]"
                      onClick={() => setDialogState({ company, action: "deny" })}
                    >
                      <X className="mr-1.5 h-3.5 w-3.5" />
                      Neka
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
            );
          })}
        </div>
      )}

      <CompanyDetailsDialog
        open={!!detailTarget}
        onOpenChange={(open) => !open && setDetailTarget(null)}
        companyId={detailTarget?.id ?? null}
        companyName={detailTarget?.name}
        category={detailTarget?.category}
        initialBusiness={detailTarget as Business}
        editHref={detailTarget ? `/companies/${detailTarget.id}/edit?from=imported` : null}
      />

      <ConfirmDialog
        open={!!dialogState}
        onOpenChange={(open) => !open && setDialogState(null)}
        title={dialogState?.action === "approve" ? "Godkänn import" : "Neka import"}
        description={
          dialogState?.action === "approve"
            ? [
                `Är du säker på att du vill godkänna ${dialogState.company.name}? Företaget blir synligt i appen utan managerinbjudan.`,
                formatDuplicateWarning(getDuplicatePeers(dialogState.company, duplicateGroups)),
              ]
                .filter(Boolean)
                .join(" ")
            : `Är du säker på att du vill neka ${dialogState?.company.name}?`
        }
        confirmLabel={dialogState?.action === "approve" ? "Godkänn" : "Neka"}
        onConfirm={handleAction}
        variant={dialogState?.action === "deny" ? "destructive" : "default"}
      />
    </div>
  );
}
