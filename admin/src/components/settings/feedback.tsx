export type Feedback = { ok: boolean; text: string } | null;

export function FeedbackBanner({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  return (
    <div
      className={`rounded-2xl border p-4 text-sm ${
        feedback.ok
          ? "border-lime/30 bg-lime/5 text-lime"
          : "border-danger/30 bg-danger/5 text-danger"
      }`}
    >
      {feedback.text}
    </div>
  );
}

export const formatDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("fr-FR", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
