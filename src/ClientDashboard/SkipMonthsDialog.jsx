// src/ClientDashboard/SkipMonthsDialog.jsx
// Skip months: the whole plan, month by month, with where each month stands. A skipped
// month is postponed (src/billing/skips.js): not due now, and the plan runs one month
// longer for the same total. Billing sees the effect before saving, and every skip keeps
// its reason and note (both required), who did it and when.
import React, { useMemo, useState } from "react";
import { doc, updateDoc, arrayUnion, serverTimestamp } from "firebase/firestore";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import db from "../firebase";
import { getActor } from "../auth/actor";
import { parseDate, todayYMD } from "../utils/dates";
import { SKIP_REASONS, skipCalendar, skipSummary, skipChange, monthsBetween } from "../billing/skips";

const money = (n) => `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
// A stored timestamp as the local calendar day (slice(0, 10) would give the UTC day).
const localDay = (v) => { const d = parseDate(v); return d ? todayYMD(d) : ""; };
const monthName = (ym, style = "short") => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", style === "long" ? { month: "long", year: "numeric" } : { month: "short" });
};
const STATUS = {
  paid: { label: "Paid", color: "success" },
  part: { label: "Partly paid", color: "warning" },
  missed: { label: "Missed", color: "error" },
  ahead: { label: "Paid ahead", color: "success" },
  upcoming: { label: "Upcoming", color: "default" },
  none: { label: "After the plan", color: "default" },
  skipped: { label: "Skipped", color: "info" },
};

function Change({ label, before, after, good }) {
  const changed = before !== after;
  return (
    <Box sx={{ minWidth: 150 }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography fontWeight={800}>
        {changed ? <><Box component="span" sx={{ color: "text.secondary", textDecoration: "line-through", fontWeight: 400, mr: 0.75 }}>{before}</Box>{after}</> : after}
      </Typography>
      {changed && good != null && <Typography variant="caption" color={good ? "success.main" : "warning.main"}>{good ? "lower" : "later"}</Typography>}
    </Box>
  );
}

export default function SkipMonthsDialog({ open, onClose, client, onSaved }) {
  // Keyed by the saved months themselves: every client snapshot (hourly sync, a teammate's
  // note) is a new object, and must not reset what is being typed here.
  const currentKey = [...new Set((client?.skipMonths || client?.skippedMonths || []).map(String))].sort().join(",");
  const current = useMemo(() => (currentKey ? currentKey.split(",") : []), [currentKey]);
  const [selected, setSelected] = useState(() => new Set(current));
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => new Date());

  // Reset to what is saved each time the box opens (or when the saved months change), and
  // take "now" then, so a tab left open past midnight does not use yesterday's date.
  React.useEffect(() => {
    if (open) { setNow(new Date()); setSelected(new Set(current)); setReason(""); setNote(""); setFrom(""); setTo(""); setError(""); }
  }, [open, current]);

  const skips = useMemo(() => [...selected].sort(), [selected]);
  const calendar = useMemo(() => (client ? skipCalendar(client, skips, now, current) : []), [client, skips, now, current]);
  const before = useMemo(() => (client ? skipSummary(client, current, now) : null), [client, current, now]);
  const after = useMemo(() => (client ? skipSummary(client, skips, now) : null), [client, skips, now]);
  const added = skips.filter((m) => !current.includes(m));
  const removed = current.filter((m) => !selected.has(m));
  const notes = client?.skipNotes || {};

  const years = useMemo(() => {
    const out = new Map();
    for (const m of calendar) {
      const y = m.ym.slice(0, 4);
      if (!out.has(y)) out.set(y, []);
      out.get(y).push(m);
    }
    return [...out.entries()];
  }, [calendar]);
  const allMonths = calendar.map((m) => m.ym);

  const toggle = (ym) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(ym)) next.delete(ym); else next.add(ym);
    return next;
  });
  const applyRange = (skip) => {
    if (!from || !to) return;
    const [a, b] = from <= to ? [from, to] : [to, from];
    setSelected((prev) => {
      const next = new Set(prev);
      for (const ym of monthsBetween(a, b)) skip ? next.add(ym) : next.delete(ym);
      return next;
    });
  };

  const save = async () => {
    if (!client?.id) return;
    if (added.length && !reason) { setError("Choose a reason for the months you are skipping."); return; }
    if (!note.trim()) { setError("Write a note: what happened and who approved it."); return; }
    setSaving(true);
    setError("");
    try {
      const actor = getActor();
      const change = skipChange({ current, next: skips, notes, reason, note: note.trim(), by: { name: actor.name, uid: actor.uid }, at: new Date().toISOString() });
      await updateDoc(doc(db, "clients", client.id), {
        skipMonths: change.skipMonths,
        skipNotes: change.skipNotes,
        skipUpdatedAt: serverTimestamp(),
        ...(change.history.length ? { skipHistory: arrayUnion(...change.history) } : {}),
      });
      onSaved({ skipMonths: change.skipMonths, skipNotes: change.skipNotes, skipHistory: [...(client.skipHistory || []), ...change.history] });
      onClose();
    } catch (e) {
      setError(e.message || "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const range = (label, value, set) => (
    <TextField select size="small" label={label} value={value} onChange={(e) => set(e.target.value)} sx={{ minWidth: 150 }}>
      {allMonths.map((ym) => <MenuItem key={ym} value={ym}>{monthName(ym, "long")}</MenuItem>)}
    </TextField>
  );

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>Skip months</DialogTitle>
      <DialogContent dividers>
        <Alert severity="info" sx={{ mb: 2 }}>
          A skipped month is <strong>moved to the end of the plan</strong>: the client doesn't pay it now, and the plan runs one month
          longer for the same total. Nothing is forgiven. Money already paid for a skipped month goes to the next month due.
        </Alert>

        {!calendar.length ? (
          <Typography color="text.secondary">This client has no monthly plan yet, so there are no months to skip.</Typography>
        ) : (
          <>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }} sx={{ mb: 2 }} useFlexGap flexWrap="wrap">
              <Typography variant="subtitle2" sx={{ mr: 1 }}>A range:</Typography>
              {range("From", from, setFrom)}
              {range("To", to, setTo)}
              <Button size="small" variant="outlined" disabled={!from || !to} onClick={() => applyRange(true)}>Skip these</Button>
              <Button size="small" disabled={!from || !to} onClick={() => applyRange(false)}>Un-skip these</Button>
              <Box sx={{ flex: 1 }} />
              <Button size="small" color="inherit" disabled={!added.length && !removed.length} onClick={() => setSelected(new Set(current))}>Undo changes</Button>
            </Stack>

            <Stack direction="row" spacing={1} sx={{ mb: 1.5 }} useFlexGap flexWrap="wrap">
              {["paid", "part", "missed", "upcoming", "skipped"].map((k) => (
                <Chip key={k} size="small" variant={k === "skipped" ? "filled" : "outlined"} color={STATUS[k].color} label={STATUS[k].label} />
              ))}
              <Typography variant="caption" color="text.secondary" sx={{ alignSelf: "center" }}>Click a month to skip it or un-skip it.</Typography>
            </Stack>

            {years.map(([year, months]) => (
              <Box key={year} sx={{ mb: 1.5 }}>
                <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 0.5 }}>{year}</Typography>
                <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: 0.75 }}>
                  {months.map((m) => {
                    const s = STATUS[m.status];
                    const isNew = added.includes(m.ym);
                    const isRemoved = removed.includes(m.ym);
                    const n = notes[m.ym];
                    const tip = m.status === "skipped"
                      ? (n ? `Skipped · ${n.reason}${n.note ? ` — ${n.note}` : ""} · ${n.by}, ${localDay(n.at)}` : isNew ? "Will be skipped" : "Skipped")
                      : m.status === "none" ? "No installment (after the plan ends)"
                      : `${s.label}: ${money(m.paid)} of ${money(m.amount)}${isRemoved ? " · will be un-skipped" : ""}`;
                    return (
                      <Tooltip key={m.ym} title={tip}>
                        <Box
                          role="button"
                          onClick={() => toggle(m.ym)}
                          sx={{
                            cursor: "pointer", borderRadius: 1.5, px: 1, py: 0.75, border: 1, userSelect: "none",
                            borderColor: m.status === "skipped" ? "info.main" : s.color === "default" ? "divider" : `${s.color}.main`,
                            bgcolor: m.status === "skipped" ? "info.main" : "background.paper",
                            color: m.status === "skipped" ? "info.contrastText" : "text.primary",
                            outline: isNew || isRemoved ? "2px dashed" : "none", outlineColor: isNew ? "info.dark" : "warning.main", outlineOffset: 1,
                            opacity: m.status === "none" ? 0.6 : 1,
                          }}
                        >
                          <Typography variant="body2" fontWeight={800}>{monthName(m.ym)}</Typography>
                          <Typography variant="caption" sx={{ display: "block", lineHeight: 1.2, color: m.status === "skipped" ? "inherit" : s.color === "default" ? "text.secondary" : `${s.color}.main` }}>
                            {m.status === "skipped" ? (isNew ? "Skip (new)" : "Skipped") : m.status === "none" ? "—" : s.label}
                          </Typography>
                        </Box>
                      </Tooltip>
                    );
                  })}
                </Box>
              </Box>
            ))}

            {(added.length > 0 || removed.length > 0) && before && after && (
              <Box sx={{ mt: 2, p: 2, borderRadius: 2, bgcolor: "action.hover" }}>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  {added.length > 0 && `Skipping ${added.length} month${added.length === 1 ? "" : "s"}`}
                  {added.length > 0 && removed.length > 0 && " · "}
                  {removed.length > 0 && `Un-skipping ${removed.length} month${removed.length === 1 ? "" : "s"}`}
                </Typography>
                <Stack direction="row" spacing={3} useFlexGap flexWrap="wrap">
                  <Change label="Past due" before={money(before.pastDue)} after={money(after.pastDue)} good={after.pastDue < before.pastDue} />
                  <Change label="Owed now" before={money(before.owedNow)} after={money(after.owedNow)} good={after.owedNow < before.owedNow} />
                  <Change label="Plan ends" before={before.endYm ? monthName(before.endYm, "long") : "—"} after={after.endYm ? monthName(after.endYm, "long") : "—"} />
                </Stack>
              </Box>
            )}

            {(added.length > 0 || removed.length > 0) && (
              <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ mt: 2 }}>
                {added.length > 0 && (
                  <TextField select size="small" required label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ minWidth: 200 }}>
                    {SKIP_REASONS.map((r) => <MenuItem key={r} value={r}>{r}</MenuItem>)}
                  </TextField>
                )}
                <TextField size="small" fullWidth required label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened and who approved it, e.g. client lost job; approved by the attorney on 12/07" />
              </Stack>
            )}
          </>
        )}

        {(client?.skipHistory || []).length > 0 && (
          <Box sx={{ mt: 2.5 }}>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>History</Typography>
            {[...client.skipHistory].reverse().slice(0, 10).map((h, i) => (
              <Typography key={i} variant="body2" color="text.secondary">
                {localDay(h.at)} · {h.by} {h.action === "skip" ? "skipped" : "un-skipped"} {(h.months || []).map((m) => monthName(m, "long")).join(", ")}
                {h.reason ? ` · ${h.reason}` : ""}{h.note ? ` — ${h.note}` : ""}
              </Typography>
            ))}
          </Box>
        )}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || (!added.length && !removed.length)}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
