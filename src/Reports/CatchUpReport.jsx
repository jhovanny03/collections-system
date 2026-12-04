// src/Reports/CatchUpReport.jsx
// Catch-up payments: clients who were past due and paid in the chosen month, how much went
// to the older months they owed, which months, and whether they are caught up now. The
// month in progress adds up to Home's "Older months" (src/billing/ledger.js catchUpForMonth).
import React, { useMemo, useState } from "react";
import { Box, Button, Chip, LinearProgress, Link, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { Link as RouterLink } from "react-router-dom";
import { useClients } from "../data/ClientsProvider";
import { catchUpForMonth } from "../billing/ledger";
import { clientName, monthLabel, money, ymOf, usePortfolio } from "../billing/portfolio";
import { StatCard, Section, Tiles, Empty } from "../ui/kit";

const VIEWS = [
  { key: "all", label: "All" },
  { key: "behind", label: "Still behind" },
  { key: "caught", label: "Caught up" },
];
const shortDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function downloadCsv(name, header, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function CatchUpReport() {
  const { clients, loading } = useClients();
  const { rows: book } = usePortfolio(clients);
  const owedNow = useMemo(() => new Map(book.map((r) => [r.id, r.pastMonthsDue || 0])), [book]);
  const now = useMemo(() => new Date(), []);
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => ymOf(new Date(now.getFullYear(), now.getMonth() - i, 1))), [now]);
  const [ym, setYm] = useState(months[0]);
  const [view, setView] = useState("all");
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const out = [];
    for (const c of clients) {
      let r = null;
      try {
        r = catchUpForMonth(c, ym, now);
      } catch (e) {
        r = null;
      }
      if (!r) continue;
      const still = owedNow.get(c.id) || 0;
      out.push({ id: c.id, name: clientName(c), caseType: c.caseType || "—", ...r, still, caught: still <= 0.005 });
    }
    return out.sort((a, b) => b.toOlder - a.toOlder);
  }, [clients, ym, now, owedNow]);

  const totals = useMemo(() => ({
    n: rows.length,
    older: rows.reduce((s, r) => s + r.toOlder, 0),
    caught: rows.filter((r) => r.caught).length,
    still: rows.filter((r) => !r.caught).reduce((s, r) => s + r.still, 0),
  }), [rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => (view === "all" || (view === "caught" ? r.caught : !r.caught)) && (!q || r.name.toLowerCase().includes(q) || r.caseType.toLowerCase().includes(q)));
  }, [rows, view, search]);

  if (loading) return <LinearProgress />;
  const label = monthLabel(ym, "long");
  const covered = (r) => r.monthsCovered.map((m) => monthLabel(m)).join(", ");

  return (
    <Box>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ mb: 2 }} alignItems={{ sm: "center" }}>
        <TextField select size="small" label="Month paid" value={ym} onChange={(e) => setYm(e.target.value)} sx={{ minWidth: 200 }}>
          {months.map((m) => <MenuItem key={m} value={m}>{monthLabel(m, "long")}{m === months[0] ? " (so far)" : ""}</MenuItem>)}
        </TextField>
        <Typography variant="body2" color="text.secondary">
          Clients who were past due and paid in {label}. Payments go to the oldest month owed first, so this is the part that paid older months.
        </Typography>
      </Stack>

      <Tiles min={200} sx={{ mb: 2 }}>
        <StatCard label="Past-due clients who paid" value={totals.n} sub={`in ${label}`} />
        <StatCard label="Toward older months" value={money(totals.older)} sub={ym === months[0] ? "Home's \"Older months\"" : "paid in the month"} tone="good" />
        <StatCard label="Now caught up" value={totals.caught} sub={totals.n ? `of ${totals.n} clients` : "—"} tone="good" />
        <StatCard label="Still owed by the rest" value={money(totals.still)} sub={`${totals.n - totals.caught} clients still behind today`} tone={totals.still > 0 ? "warn" : "default"} />
      </Tiles>

      <Section
        title={`Catch-up payments · ${label}`}
        pad={false}
        action={
          <Button size="small" disabled={!shown.length} onClick={() => downloadCsv(`catch-up-payments-${ym}.csv`, ["Client", "Case type", "Payments in month", "Toward older months", "Months covered", `Toward ${label}`, "Still owed today", "Status"],
            shown.map((r) => [r.name, r.caseType, r.payments.map((p) => `${p.date} ${p.amount.toFixed(2)}`).join("; "), r.toOlder.toFixed(2), covered(r), r.toThis.toFixed(2), r.still.toFixed(2), r.caught ? "Caught up" : "Still behind"]))}
          >
            Download CSV
          </Button>
        }
      >
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ px: 2.25, pb: 1.5 }} alignItems={{ sm: "center" }}>
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
            {VIEWS.map((v) => <ToggleButton key={v.key} value={v.key}>{v.label}</ToggleButton>)}
          </ToggleButtonGroup>
          <TextField size="small" placeholder="Search client or case type" value={search} onChange={(e) => setSearch(e.target.value)} sx={{ minWidth: 240 }} />
        </Stack>
        {shown.length ? (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Client</TableCell>
                  <TableCell>Paid</TableCell>
                  <TableCell align="right">Toward older months</TableCell>
                  <TableCell>Months covered</TableCell>
                  <TableCell align="right">Toward {monthLabel(ym)}</TableCell>
                  <TableCell align="right">Still owed today</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={r.id} hover>
                    <TableCell>
                      <Link component={RouterLink} to={`/client/${r.id}`} fontWeight={700} underline="hover">{r.name}</Link>
                      <Typography variant="caption" color="text.secondary" component="div">{r.caseType}</Typography>
                    </TableCell>
                    <TableCell>{r.payments.map((p) => <Typography key={p.date} variant="body2" noWrap>{shortDay(p.date)} · {money(p.amount)}</Typography>)}</TableCell>
                    <TableCell align="right"><Typography fontWeight={800}>{money(r.toOlder)}</Typography></TableCell>
                    <TableCell>{covered(r)}</TableCell>
                    <TableCell align="right">{r.toThis > 0.005 ? money(r.toThis) : "—"}</TableCell>
                    <TableCell align="right">{r.still > 0.005 ? money(r.still) : "—"}</TableCell>
                    <TableCell>{r.caught ? <Chip size="small" color="success" label="Caught up" /> : <Chip size="small" color="warning" label="Still behind" />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        ) : (
          <Box sx={{ p: 2.25 }}><Empty title={rows.length ? "No clients match" : `No past-due client has paid in ${label} yet`} /></Box>
        )}
      </Section>
    </Box>
  );
}
