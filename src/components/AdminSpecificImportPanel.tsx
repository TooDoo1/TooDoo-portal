import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  importSpecificBusinesses,
  type ManualOrgImportSummary,
} from "@/lib/api";
import { toast } from "sonner";

type Props = {
  onCompleted?: () => void;
};

function actionLabel(action: ManualOrgImportSummary["rows"][number]["action"]): string {
  switch (action) {
    case "created":
      return "Skapad";
    case "updated":
      return "Uppdaterad";
    case "merged":
      return "Sammanfogad";
    case "skipped":
      return "Hoppad över";
    case "error":
      return "Fel";
    default:
      return action;
  }
}

export function AdminSpecificImportPanel({ onCompleted }: Props) {
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [orgNr, setOrgNr] = useState("");
  const [csv, setCsv] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [skipAi, setSkipAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<ManualOrgImportSummary | null>(null);

  const handleSubmit = async () => {
    const businesses = [];
    if (name.trim() && city.trim() && orgNr.trim()) {
      businesses.push({ name: name.trim(), city: city.trim(), orgNr: orgNr.trim() });
    }
    if (businesses.length === 0 && !csv.trim()) {
      toast.error("Fyll i namn, stad och org.nr — eller klistra in CSV");
      return;
    }
    setBusy(true);
    try {
      const result = await importSpecificBusinesses({
        ...(businesses.length > 0 ? { businesses } : {}),
        ...(csv.trim() ? { csv } : {}),
        dryRun,
        skipAi,
      });
      setSummary(result);
      toast.message(
        dryRun
          ? `Dry run: ${result.created} skulle skapas, ${result.skipped} hoppades över`
          : `Import klar: ${result.created} skapade, ${result.updated + result.merged} uppdaterade, ${result.skipped} hoppade över`,
      );
      if (!dryRun && result.created + result.updated + result.merged > 0) {
        onCompleted?.();
      }
    } catch (error) {
      const message = error instanceof ApiError ? error.message : "Kunde inte importera";
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="bg-card border-border">
      <CardContent className="p-5 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Lägg till specifika företag</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Namn + stad + org.nr. SCB hittar arbetsstället och samma importflöde som vanligt körs
            (PENDING i kön, sedan AI-beskrivning).
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="specific-name">Namn</Label>
            <Input
              id="specific-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Café Lagom"
              disabled={busy}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="specific-city">Stad</Label>
            <Input
              id="specific-city"
              value={city}
              onChange={(event) => setCity(event.target.value)}
              placeholder="Helsingborg"
              disabled={busy}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="specific-org">Org.nr</Label>
            <Input
              id="specific-org"
              value={orgNr}
              onChange={(event) => setOrgNr(event.target.value)}
              placeholder="556012-5790"
              disabled={busy}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="specific-csv">Eller CSV (name,city,orgNr)</Label>
          <Textarea
            id="specific-csv"
            value={csv}
            onChange={(event) => setCsv(event.target.value)}
            placeholder={"Café Lagom,Helsingborg,556012-5790"}
            rows={3}
            disabled={busy}
            className="font-mono text-sm"
          />
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm text-foreground">
              <Checkbox
                checked={dryRun}
                onCheckedChange={(value) => setDryRun(value === true)}
                disabled={busy}
              />
              Dry run
            </label>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <Checkbox
                checked={skipAi}
                onCheckedChange={(value) => setSkipAi(value === true)}
                disabled={busy}
              />
              Hoppa över AI
            </label>
          </div>
          <Button
            onClick={() => void handleSubmit()}
            disabled={busy}
            className="bg-accent hover:bg-accent/90 text-accent-foreground"
          >
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Importera
          </Button>
        </div>

        {summary ? (
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-3 text-sm space-y-2">
            <p className="text-foreground">
              {summary.scanned} rader · {summary.created} skapade · {summary.updated} uppdaterade ·{" "}
              {summary.merged} sammanfogade · {summary.skipped} hoppade över · {summary.errors} fel
              {summary.aiSkippedReason ? ` · AI: ${summary.aiSkippedReason}` : ""}
            </p>
            <ul className="space-y-1">
              {summary.rows.map((row, index) => (
                <li key={`${row.orgNr}-${index}`} className="text-muted-foreground">
                  <span className="text-foreground">{actionLabel(row.action)}</span>
                  {" · "}
                  {row.name} · {row.city} · {row.orgNr}
                  {row.reason !== "ok" ? ` · ${row.reason}` : ""}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
