import { ShieldCheck, AlertTriangle } from "lucide-react";

export default function CitationBadge({ verification }) {
  if (!verification || verification.status === "none") {
    return null;
  }

  const { status, total, verified = [], unverified = [] } = verification;

  if (status === "verified") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-700/60 text-emerald-300"
        title="All inline citations match retrieved source pages"
      >
        <ShieldCheck className="w-3 h-3" />
        <span>
          Verified ({verified.length}/{total})
        </span>
      </span>
    );
  }

  const unverifiedList = unverified.map((u) => u.citation).join(", ");
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${
        status === "partial"
          ? "bg-amber-950/70 border-amber-700/60 text-amber-300"
          : "bg-rose-950/70 border-rose-700/60 text-rose-300"
      }`}
      title={`Unmatched citations: ${unverifiedList}`}
    >
      <AlertTriangle className="w-3 h-3" />
      <span>
        {verified.length}/{total} citations verified
      </span>
    </span>
  );
}
