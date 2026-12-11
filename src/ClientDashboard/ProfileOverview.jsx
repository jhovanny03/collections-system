// src/ClientDashboard/ProfileOverview.jsx
// Client page, Overview tab: the plan month by month and where it stands, from the same
// ledger as Home and Reports (src/billing/ledger.js). `client` is the billing view of the
// client (MyCase payments included, see ClientDashboard).
import React, { useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, LinearProgress, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography,
} from "@mui/material";
import { planLedger, unpaidInitial, isWaitingCertification } from "../billing/ledger";
import { planViews, sortedPlans } from "../billing/plans";
import { parseDate, todayYMD } from "../utils/dates";
import { stretches } from "../billing/amountChange";
import { Section } from "../ui/kit";
import { arrangementOf, PRO_BONO } from "../billing/arrangement";
import { arrangementBalanceText, arrangementDetails, arrangementInfo } from "./ArrangementChip";

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const pad2 = (n) => String(n).padStart(2, "0");
const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
export const monthName = (ym, long = false) => {
  const [y, m] = String(ym).split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: long ? "long" : "short", year: "numeric" });
};
const shortDate = (d) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/** One plan: every installment (past and future) with what paid it, as of today. */
export function planRows(view, today = new Date()) {
  const far = new Date(today.getFullYear() + 30, 0, 1);
  const { months, balance, paidTotal, writtenOff = 0, arrangement = null } = planLedger(view, far, today);
  const cur = ymOf(today);
  const rows = months.map((m) => {
    const left = Math.max(0, m.amount - m.paid);
    const dueYet = m.due <= today;
    let status;
    if (left <= 0.005) status = m.ym > cur || !dueYet ? "ahead" : "paid";
    else if (!dueYet) status = m.ym === cur ? "due" : "upcoming";
    else status = m.paid > 0.005 ? "part" : "missed";
    return { ...m, left, status };
  });
  // Pro bono: the plan's total still includes what was written off.
  return { rows, balance, paidTotal, writtenOff, arrangement, total: balance + writtenOff + paidTotal, endYm: months.length ? months[months.length - 1].ym : null };
}

const STATUS = {
  paid: { label: "Paid", color: "success" },
  ahead: { label: "Paid ahead", color: "success" },
  part: { label: "Part paid", color: "warning" },
  missed: { label: "Not paid", color: "error" },
  due: { label: "Due", color: "info" },
  upcoming: { label: "Upcoming", color: "default" },
};

function PlanLedger({ view, title, today }) {
  const [all, setAll] = useState(false);
  const { rows, balance, paidTotal, writtenOff, arrangement, total, endYm } = useMemo(() => planRows(view, today), [view, today]);
  const cur = ymOf(today);
  // Around today: the last 6 months and the next 6, unless "show all".
  const found = rows.findIndex((r) => r.ym >= cur);
  const at = found < 0 ? rows.length : found;
  const shown = all ? rows : rows.slice(Math.max(0, at - 6), at + 6);
  const pct = total > 0 ? Math.min(100, (paidTotal / total) * 100) : 0;
  const changes = useMemo(() => stretches(view, Math.max(12, rows.length + 1)).filter((s) => !endYm || s.from <= endYm), [view, rows.length, endYm]);
  const behind = rows.filter((r) => r.status === "missed" || r.status === "part");

  return (
    <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "1.6fr 1fr" }, alignItems: "start" }}>
      <Section title={title} subtitle="Due on the 15th · same math as Home and Reports" pad={false}
        action={rows.length > shown.length || all ? <Button size="small" onClick={() => setAll((x) => !x)}>{all ? "Around today" : `Show all ${rows.length}`}</Button> : null}>
        {rows.length === 0 ? (
          <Typography color="text.secondary" sx={{ px: 2.25, pb: 2 }}>{arrangement ? (arrangement === PRO_BONO ? "Pro bono: no installments fall due." : "Pays when able: no installments fall due.") : "No installments on this plan."}</Typography>
        ) : (
          <Table size="small">
            <TableHead>
              <TableRow><TableCell>Month</TableCell><TableCell align="right">Due</TableCell><TableCell align="right">Paid toward it</TableCell><TableCell>Status</TableCell><TableCell>Paid by</TableCell></TableRow>
            </TableHead>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.ym} hover selected={r.ym === cur}>
                  <TableCell sx={{ fontWeight: 700 }}>{monthName(r.ym)}</TableCell>
                  <TableCell align="right">{money(r.amount)}</TableCell>
                  <TableCell align="right">{r.paid > 0.005 ? money(r.paid) : "—"}</TableCell>
                  <TableCell><Chip size="small" label={r.status === "due" ? `Due ${shortDate(r.due)}` : STATUS[r.status].label} color={STATUS[r.status].color} variant={r.status === "upcoming" ? "outlined" : "filled"} /></TableCell>
                  <TableCell sx={{ color: "text.secondary", fontSize: 12.5 }}>{(r.pieces || []).map((p) => `${shortDate(p.date)} ${money(p.amount)}`).join(" · ")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      <Stack spacing={2}>
        <Section title="Plan">
          <Typography variant="body2"><b>{money(total)}</b> in installments{endYm ? <> · ends <b>{monthName(endYm, true)}</b></> : null}</Typography>
          <LinearProgress variant="determinate" value={pct} color="success" sx={{ height: 8, borderRadius: 99, my: 1.25 }} />
          <Typography variant="body2" color="text.secondary">{money(paidTotal)} paid · {arrangement ? `${arrangement === PRO_BONO ? "$0 left · " : ""}${arrangementBalanceText(arrangement, balance, writtenOff)}` : `${money(balance)} left`}{behind.length ? ` · ${behind.length} installment${behind.length === 1 ? "" : "s"} behind` : ""}</Typography>
        </Section>
        <Section title="Monthly amounts" subtitle="Change them on Plan & invoices">
          <Stack spacing={0.75}>
            {changes.map((s, i) => (
              <Stack key={i} direction="row" justifyContent="space-between" spacing={1}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>{money(s.amount)} a month</Typography>
                <Typography variant="body2" color="text.secondary">
                  {i === changes.length - 1 ? `from ${monthName(s.from)}` : s.from === s.to ? monthName(s.from) : `${monthName(s.from)} – ${monthName(s.to)}`}
                </Typography>
              </Stack>
            ))}
            {!changes.length && <Typography variant="body2" color="text.secondary">No plan yet.</Typography>}
          </Stack>
        </Section>
      </Stack>
    </Box>
  );
}

export default function ProfileOverview({ client, today = new Date() }) {
  const views = useMemo(() => planViews(client), [client]);
  const plans = sortedPlans(client);
  const status = String(client.status || "active").toLowerCase();
  const initialOwed = unpaidInitial(client, today);
  const notes = [];
  if (status === "closed") notes.push(["info", "This client is closed: nothing is counted as owed."]);
  if (status === "paused") notes.push(["warning", `Paused${parseDate(client.pauseStartedAt) ? ` since ${todayYMD(parseDate(client.pauseStartedAt))}` : ""}: no installments are added while paused.`]);
  if (isWaitingCertification(client)) notes.push(["info", "Waiting for the U visa certification: the monthly plan starts once it is recorded."]);
  if (client.awaitingPlan) notes.push(["info", "Waiting for a plan: set it up on Case Setup."]);
  if (client.payInFull) notes.push(["success", client.payInFullDue ? `Pay in full: the rest is due by ${client.payInFullDue}.` : "Pay in full: no monthly plan."]);
  const arrangement = status === "closed" ? null : arrangementOf(client);
  if (arrangement) notes.push(["info", `${arrangement === PRO_BONO ? "Pro bono: owes nothing; whatever was left is written off. Payments already made stay in history." : "Pays when able: no monthly installment falls due, so never late; any payment lowers the balance."} ${arrangementDetails(arrangementInfo({ client }))}`.trim()]);
  if (initialOwed > 0.005) notes.push(["warning", `Initial payment not paid: ${money(initialOwed)} (followed up on Initial payments).`]);
  if (!client.payInFull && !client.awaitingPlan && !client.expectedAnchor && !client.firstInstallmentDate && !plans.length) notes.push(["warning", "No first installment date, so no plan can be worked out."]);

  return (
    <Stack spacing={2}>
      {notes.map(([sev, text], i) => <Alert key={i} severity={sev} variant="outlined">{text}</Alert>)}
      <Section title="Fee">
        <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 1, sm: 4 }}>
          <Box><Typography variant="caption" color="text.secondary">Total fee</Typography><Typography fontWeight={800}>{money(client.invoiceTotal)}</Typography></Box>
          <Box><Typography variant="caption" color="text.secondary">Initial payment</Typography><Typography fontWeight={800}>{money(client.initialPaymentAmount)}{client.initialPaymentDate && !String(client.initialPaymentDate).startsWith("1900") ? <Typography component="span" variant="body2" color="text.secondary"> · {String(client.initialPaymentDate).slice(0, 10)}</Typography> : null}</Typography></Box>
          <Box><Typography variant="caption" color="text.secondary">Plans</Typography><Typography fontWeight={800}>{plans.length || (client.firstInstallmentDate ? 1 : 0)}</Typography></Box>
        </Stack>
      </Section>
      {views.map((v, i) => {
        const p = plans[i];
        const title = views.length > 1 ? `Plan ${i + 1} · MyCase invoice ${p?.invoiceNumber || p?.invoiceId}${p?.service ? ` (${p.service})` : ""}` : "Month by month";
        return <PlanLedger key={p?.invoiceId || i} view={v} title={title} today={today} />;
      })}
      {(client.cases || []).length > 0 && (
        <Section title="Earlier cases on this record">
          {[...client.cases].reverse().map((k, i) => (
            <Typography key={i} variant="body2">{k.label || k.caseType || `Case ${i + 1}`} · fee {money(k.invoiceTotal)}{k.archivedAt ? ` · archived ${String(k.archivedAt).slice(0, 10)}` : ""}</Typography>
          ))}
        </Section>
      )}
    </Stack>
  );
}
