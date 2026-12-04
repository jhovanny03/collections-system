// src/ClientDashboard/InvoicesCard.jsx
// Client page, Plan & invoices tab: the case's MyCase invoices, how billing tagged each one,
// and what has been paid on it. Totals are set in MyCase (and tags on Case Setup).
import React from "react";
import { Chip, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { sortedPlans } from "../billing/plans";
import { Section } from "../ui/kit";

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const ROLE = { initial: ["Initial", "primary"], installment: ["Installment plan", "success"], full: ["Paid in full", "success"], other: ["Other", "default"] };

export default function InvoicesCard({ client }) {
  const roles = client.invoiceRoles || {};
  const services = client.invoiceServices || {};
  const plans = sortedPlans(client);
  const ids = [...new Set([...Object.keys(roles), ...plans.map((p) => String(p.invoiceId))])];
  if (!ids.length) {
    return (
      <Section title="Invoices">
        <Typography variant="body2" color="text.secondary">
          No MyCase invoices tagged for this client{client.myCaseLink ? "" : " (no MyCase link)"}. Fee {money(client.invoiceTotal)}, initial payment {money(client.initialPaymentAmount)}.
        </Typography>
      </Section>
    );
  }
  const paidOn = (id) => (client.payments || []).filter((p) => String(p.invoiceId || "") === id).reduce((s, p) => s + Number(p.amount || 0), 0);
  return (
    <Section title="Invoices" subtitle="From MyCase. Tags are set on Case Setup (admins: Fix invoices & plans)." pad={false}>
      <Table size="small">
        <TableHead><TableRow><TableCell>Invoice</TableCell><TableCell>Tag</TableCell><TableCell>Service</TableCell><TableCell align="right">Plan / amount</TableCell><TableCell align="right">Paid on it</TableCell></TableRow></TableHead>
        <TableBody>
          {ids.map((id) => {
            const plan = plans.find((p) => String(p.invoiceId) === id);
            const [label, color] = ROLE[roles[id] || (plan ? "installment" : "other")] || [roles[id], "default"];
            const amount = plan ? plan.total : roles[id] === "initial" || roles[id] === "full" ? client.initialPaymentAmount : null;
            return (
              <TableRow key={id} hover>
                <TableCell sx={{ fontWeight: 700 }}>{plan?.invoiceNumber || id}</TableCell>
                <TableCell><Chip size="small" label={label} color={color} variant="outlined" /></TableCell>
                <TableCell sx={{ color: "text.secondary" }}>{plan?.service || services[id] || "—"}</TableCell>
                <TableCell align="right">{amount != null ? money(amount) : "—"}{plan ? <Typography component="span" variant="caption" color="text.secondary"> · {money(plan.monthlyAmount)}/mo</Typography> : null}</TableCell>
                <TableCell align="right">{money(paidOn(id))}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Section>
  );
}
