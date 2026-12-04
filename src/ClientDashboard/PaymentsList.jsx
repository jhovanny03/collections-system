// src/ClientDashboard/PaymentsList.jsx
// Client page, Payments tab: the payments the figures use, read only. Payments are taken
// and refunded in MyCase and arrive with the hourly sync; nothing is typed in here any more.
// `client` is the billing view (MyCase payments included); typed payments kept from
// before are listed apart when MyCase replaced them.
import React, { useMemo, useState } from "react";
import { Alert, Button, Chip, Collapse, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { Section } from "../ui/kit";

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (s) => (s ? new Date(`${String(s).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
const ROLE = { initial: "Initial payment", installment: "Installment", full: "Paid in full", other: "Other invoice" };
const fromMyCase = (p) => p.unlogged || p.source === "mycase" || p.recordedBy === "MyCase sync" || String(p.paymentId || "").startsWith("mycase_");

function countsToward(client, p) {
  const role = (client.invoiceRoles || {})[String(p.invoiceId || "")];
  if (role) return ROLE[role] || role;
  if (p.kind === "initial") return "Initial payment";
  const init = String(client.initialPaymentDate || "").slice(0, 10);
  if (init && !init.startsWith("1900") && String(p.date || "").slice(0, 10) <= init) return "Initial payment";
  return "Installments";
}

function PaymentTable({ client, list }) {
  return (
    <Table size="small">
      <TableHead><TableRow><TableCell>Date</TableCell><TableCell align="right">Amount</TableCell><TableCell>From</TableCell><TableCell>Counts toward</TableCell><TableCell>Invoice</TableCell></TableRow></TableHead>
      <TableBody>
        {list.map((p, i) => (
          <TableRow key={p.paymentId || p.id || i} hover>
            <TableCell>{day(p.date)}</TableCell>
            <TableCell align="right" sx={{ fontWeight: 800 }}>{money(p.amount)}</TableCell>
            <TableCell>{fromMyCase(p) ? <Chip size="small" label="MyCase" color="primary" variant="outlined" /> : <Chip size="small" label={p.recordedBy ? `Typed · ${p.recordedBy}` : "Typed in the app"} variant="outlined" />}</TableCell>
            <TableCell>{countsToward(client, p)}</TableCell>
            <TableCell sx={{ color: "text.secondary" }}>{p.invoiceNumber || p.invoiceId || "—"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function PaymentsList({ client }) {
  const [showTyped, setShowTyped] = useState(false);
  const sortDesc = (a, b) => String(b.date || "").localeCompare(String(a.date || ""));
  const list = useMemo(() => (client.payments || []).filter((p) => Number(p.amount) > 0).sort(sortDesc), [client.payments]);
  const typed = useMemo(() => (client.typedPayments || []).filter((p) => Number(p.amount) > 0).sort(sortDesc), [client.typedPayments]);
  const total = list.reduce((s, p) => s + Number(p.amount || 0), 0);
  const noLink = !client.myCaseLink && !client.mycaseCaseId;

  return (
    <Section pad={false} title="Payments" subtitle={`${list.length} payment${list.length === 1 ? "" : "s"} · ${money(total)}${noLink ? "" : " · from MyCase, updated every hour"}`}>
      {noLink && (
        <Alert severity="warning" variant="outlined" sx={{ mx: 2.25, mb: 1.5 }}>
          This client has no MyCase link, so no new payments come in. Add the MyCase link (or close the client) so the figures stay right.
        </Alert>
      )}
      {list.length ? <PaymentTable client={client} list={list} /> : <Typography color="text.secondary" sx={{ px: 2.25, pb: 2 }}>No payments yet.</Typography>}
      {typed.length > 0 && (
        <>
          <Button size="small" sx={{ m: 1.5 }} onClick={() => setShowTyped((x) => !x)}>
            {showTyped ? "Hide" : "Show"} the {typed.length} payment{typed.length === 1 ? "" : "s"} typed in by hand before (not counted)
          </Button>
          <Collapse in={showTyped}><PaymentTable client={client} list={typed} /></Collapse>
        </>
      )}
    </Section>
  );
}
