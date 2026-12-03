// src/pages/FailedPayments.jsx
// Failed payments ("Day by day"): every charge MyCase tried and couldn't make, for this month
// and the 2 before. A chart of failed tries per day (green = that client paid later, red =
// not paid since, orange = today, MyCase may still retry); click a day to see who failed
// then. The table lists each client with every try, what happened since, and a call log.
// Prepared on the server (functions/failedPayments.js) into portfolio/failedPayments.
// How each try was made is a guess (MyCase doesn't say): a note the client typed = they
// paid online; the 15th with no note = likely autopay; else likely charged by the firm.
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Card, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, LinearProgress, Link as MuiLink, MenuItem,
  Snackbar, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField, Tooltip, Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import KeyboardArrowDownRounded from "@mui/icons-material/KeyboardArrowDownRounded";
import PhoneRounded from "@mui/icons-material/PhoneRounded";
import { Link as RouterLink } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import db from "../firebase";
import { useAuth } from "../auth/useAuth";
import { money, monthLabel } from "../billing/portfolio";
import { FONT_HEADING } from "../theme/brand";
import { PageHeader, Empty } from "../ui/kit";
import { Ring, grow } from "../Dashboard/homeCharts";
import { updateClientCommunication } from "../ClientFollowUps/followUps.service";

const MYCASE_CASE = "https://rahmanlawpllc.mycase.com/court_cases/";
const SOURCES = {
  auto: { label: "Likely autopay", color: "#B86E00", bg: "#FFF3DF", tip: "Failed on the 15th with no note: installments are charged automatically that day. A guess: MyCase doesn't say." },
  online: { label: "Client paid online", color: "#2F6DB5", bg: "#E6EEF8", tip: "The client typed a note with the payment, so they paid it themselves online." },
  firm: { label: "Likely charged by the firm", color: "#000C66", bg: "#E7E9F7", tip: "Not on the due date and no note: most likely someone at the firm ran the card. A guess: MyCase doesn't say." },
};
const OUTCOMES = ["Card updated, will retry", "Paid another way", "Will pay on a date", "Wrong card on file", "No answer", "Other"];
const VIEWS = [["open", "Not paid since"], ["recovered", "Paid later"], ["all", "Everyone"]];
const pad2 = (n) => String(n).padStart(2, "0");
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const shortDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—");

function SourceChip({ src }) {
  const s = SOURCES[src] || SOURCES.firm;
  return (
    <Tooltip title={s.tip}>
      <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, px: 0.9, py: "1px", borderRadius: 1.5, fontSize: 11, fontWeight: 800, color: s.color, bgcolor: s.bg, whiteSpace: "nowrap", cursor: "help",
        "&::before": { content: '""', width: 6, height: 6, borderRadius: "50%", bgcolor: "currentColor" } }}>
        {s.label}
      </Box>
    </Tooltip>
  );
}

function Dots({ c }) {
  return (
    <Stack direction="row" spacing={0.4} alignItems="center">
      {c.tries.map((t, i) => <Box key={i} sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "error.main" }} />)}
      {c.paid && <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "success.main" }} />}
      <Typography variant="caption" fontWeight={800} sx={{ pl: 0.5 }}>{c.tries.length}</Typography>
    </Stack>
  );
}

function Side({ title, children, accent }) {
  return (
    <Card sx={{ p: 2, mb: 1.5, ...(accent ? { borderLeft: 4, borderLeftColor: accent } : {}) }}>
      <Typography variant="body2" fontWeight={800} color="text.secondary" sx={{ mb: 1 }}>{title}</Typography>
      {children}
    </Card>
  );
}

export default function FailedPayments() {
  const theme = useTheme();
  const { isEditorOrHigher } = useAuth();
  const editor = isEditorOrHigher();
  const [data, setData] = useState(undefined); // undefined = loading, null = not prepared yet
  const [ym, setYm] = useState(null);
  const [day, setDay] = useState(null);
  const [view, setView] = useState("open");
  const [open, setOpen] = useState(null);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState(25);
  const [logFor, setLogFor] = useState(null);
  const [outcome, setOutcome] = useState(OUTCOMES[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [logged, setLogged] = useState({}); // caseId -> outcome (this visit)
  const today = todayIso();

  useEffect(() => {
    getDoc(doc(db, "portfolio", "failedPayments"))
      .then((s) => {
        const d = s.exists() ? s.data() : null;
        setData(d);
        if (d) setYm(Object.keys(d.months || {}).sort().pop());
      })
      .catch(() => setData(null));
  }, []);

  const m = data && ym ? data.months[ym] : null;
  const rows = useMemo(() => {
    if (!m) return [];
    return m.clients
      .filter((c) => (view === "all" ? true : c.status === view))
      .filter((c) => !day || c.tries.some((t) => t.d === day))
      .sort((a, b) => b.last.localeCompare(a.last) || (b.owes || 0) - (a.owes || 0));
  }, [m, view, day]);
  useEffect(() => setPage(0), [view, day, ym]);

  async function saveLog() {
    const c = logFor;
    setBusy(true);
    try {
      await updateClientCommunication(c.clientId, { message: `[Follow-Ups • Failed payment • ${outcome}] ${note.trim()}`.trim() });
      setLogged((x) => ({ ...x, [c.caseId]: outcome }));
      setToast(`Logged for ${c.name}: ${outcome}.`);
      setLogFor(null);
      setNote("");
    } catch (e) {
      setToast(`Could not save: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Client", "In Collections", "Tries", "First try", "Last try", "Failed amount", "How (guess)", "Method", "Paid later", "Paid on", "Owes now", "Last contact", "MyCase case"];
    const lines = m.clients.map((c) => [c.name, c.inApp ? "yes" : "no", c.tries.length, c.first, c.last, c.failedAmt, SOURCES[c.lastSrc].label, c.method, c.paid ? c.paid.a : "", c.paid ? c.paid.d : "", c.owes ?? "", c.contact ? `${c.contact.outcome} (${c.contact.by})` : "", MYCASE_CASE + c.caseId]);
    const url = URL.createObjectURL(new Blob([[head, ...lines].map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `failed-payments-${ym}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (data === undefined) return <LinearProgress />;
  if (!m) {
    return (
      <Box>
        <PageHeader title="Failed payments" />
        <Card><Empty title="Not prepared yet">The failed payments list is prepared with the figures after the next MyCase sync.</Empty></Card>
      </Box>
    );
  }

  const k = m.k;
  const max = Math.max(1, ...m.days.map((d) => d.failed));
  const isCurrent = ym === today.slice(0, 7);
  const srcTotal = Object.values(k.bySource).reduce((t, n) => t + n, 0) || 1;
  const shown = rows.slice(page * perPage, page * perPage + perPage);
  const busiestDays = (k.busiest || []).map((b) => `${monthLabel(ym, "long").split(" ")[0]} ${b.d}`).join(" and ");

  return (
    <Box>
      <PageHeader
        title="Failed payments"
        subtitle="Every payment MyCase tried and couldn't charge (card declined, bank returned), day by day, and who paid later. Click a day on the chart to see who failed then."
        actions={<>
          <TextField select size="small" value={ym} onChange={(e) => { setYm(e.target.value); setDay(null); setOpen(null); }} sx={{ minWidth: 160 }}>
            {Object.keys(data.months).sort().reverse().map((key) => <MenuItem key={key} value={key}>{monthLabel(key, "long")}</MenuItem>)}
          </TextField>
          <Button variant="outlined" onClick={downloadCsv}>Download CSV</Button>
        </>}
      />

      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) 310px" }, alignItems: "start" }}>
        <Box sx={{ minWidth: 0 }}>
          {/* Day by day */}
          <Card sx={{ p: 2.25, pb: 1.5 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="flex-end" spacing={2} flexWrap="wrap" useFlexGap>
              <Box>
                <Typography variant="caption" fontWeight={800} color="text.secondary" sx={{ letterSpacing: ".12em", textTransform: "uppercase" }}>{monthLabel(ym, "long")} · failed tries per day</Typography>
                <Typography sx={{ font: `700 28px ${FONT_HEADING}`, lineHeight: 1.2 }}>{k.attempts} tries · {k.clients} clients</Typography>
              </Box>
              {day ? (
                <Button size="small" onClick={() => setDay(null)}>Showing {shortDate(day)} · show all ✕</Button>
              ) : (
                <Typography variant="body2" color="text.secondary" fontWeight={700}>{k.busiestShare}% failed on {busiestDays}</Typography>
              )}
            </Stack>
            <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${m.days.length}, 1fr)`, gap: "4px", height: 190, alignItems: "end", mt: 2 }}>
              {m.days.map((d, i) => {
                const isToday = d.iso === today;
                const notPaid = d.failed - d.recovered;
                return (
                  <Tooltip key={d.iso} title={d.failed ? `${shortDate(d.iso)}: ${d.failed} failed (${money(d.amount)}), ${d.recovered} of those clients paid later` : `${shortDate(d.iso)}: none failed`}>
                    <Box onClick={() => d.failed && setDay(day === d.iso ? null : d.iso)}
                      sx={{ height: `${Math.max(d.failed ? 3 : 0, (d.failed / max) * 100)}%`, display: "flex", flexDirection: "column-reverse", borderRadius: "6px 6px 3px 3px", overflow: "hidden",
                        cursor: d.failed ? "pointer" : "default", opacity: day && day !== d.iso ? 0.35 : 1, transition: "opacity .2s",
                        transformOrigin: "bottom", animation: `${grow} .7s cubic-bezier(.2,.8,.2,1) both`, animationDelay: `${i * 15}ms` }}>
                      <Box sx={{ flex: d.recovered, bgcolor: "success.main" }} />
                      <Box sx={{ flex: notPaid, bgcolor: isToday ? "warning.main" : "error.main" }} />
                    </Box>
                  </Tooltip>
                );
              })}
            </Box>
            <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${m.days.length}, 1fr)`, gap: "4px", mt: 0.75 }}>
              {m.days.map((d) => <Typography key={d.iso} variant="caption" color="text.secondary" fontWeight={800} textAlign="center" sx={{ fontSize: 10.5 }}>{d.d === 1 || d.d % 5 === 0 ? d.d : ""}</Typography>)}
            </Box>
            <Stack direction="row" spacing={2} useFlexGap flexWrap="wrap" sx={{ mt: 1 }}>
              {[["success.main", "Paid later"], ["error.main", "Not paid since"], ...(isCurrent ? [["warning.main", "Today (MyCase may retry)"]] : [])].map(([c, l]) => (
                <Typography key={l} variant="caption" fontWeight={700} color="text.secondary"><Box component="span" sx={{ display: "inline-block", width: 10, height: 10, borderRadius: 0.75, bgcolor: c, mr: 0.75, verticalAlign: -1 }} />{l}</Typography>
              ))}
            </Stack>
          </Card>

          {/* Who failed */}
          <Card sx={{ mt: 2, overflow: "hidden" }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: "divider" }} flexWrap="wrap" useFlexGap>
              <Typography variant="h6" sx={{ mr: "auto" }}>{day ? `Failed on ${shortDate(day)}` : `Who failed in ${monthLabel(ym, "long").split(" ")[0]}`}</Typography>
              {VIEWS.map(([key, l]) => {
                const n = key === "all" ? k.clients : key === "open" ? k.open : k.recovered;
                return <Chip key={key} label={`${l} · ${n}`} onClick={() => setView(key)} color={view === key ? "primary" : "default"} variant={view === key ? "filled" : "outlined"} sx={{ fontWeight: 800 }} />;
              })}
            </Stack>
            {rows.length === 0 ? (
              <Empty title="No one here" />
            ) : (
              <>
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell padding="checkbox" />
                        <TableCell>Client</TableCell>
                        <TableCell>Tries</TableCell>
                        <TableCell>Last try</TableCell>
                        <TableCell>How</TableCell>
                        <TableCell>Since then</TableCell>
                        <TableCell align="right">Owes now</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {shown.map((c) => {
                        const isOpen = open === c.caseId;
                        const loggedNow = logged[c.caseId];
                        const since = c.paid
                          ? <Chip size="small" color="success" variant="outlined" label={`Paid ${money(c.paid.a)} · ${shortDate(c.paid.d)}`} sx={{ fontWeight: 800 }} />
                          : loggedNow || c.contact
                            ? <Tooltip title={c.contact && !loggedNow ? `${c.contact.by} · ${shortDate(c.contact.at)}${c.contact.note ? ` · ${c.contact.note}` : ""}` : "Logged just now"}><Chip size="small" color="info" variant="outlined" label={loggedNow || c.contact.outcome} sx={{ fontWeight: 800, maxWidth: 220 }} /></Tooltip>
                            : <Chip size="small" color="error" variant="outlined" label={c.inApp ? "Not contacted" : "Not in Collections"} sx={{ fontWeight: 800 }} />;
                        return (
                          <React.Fragment key={c.caseId}>
                            <TableRow hover onClick={() => setOpen(isOpen ? null : c.caseId)} sx={{ cursor: "pointer", "& > td": { borderBottom: isOpen ? 0 : undefined } }}>
                              <TableCell padding="checkbox"><IconButton size="small"><KeyboardArrowDownRounded fontSize="small" sx={{ transform: isOpen ? "rotate(180deg)" : "none", transition: "transform .2s" }} /></IconButton></TableCell>
                              <TableCell>
                                <Typography fontWeight={800} variant="body2">{c.name}</Typography>
                                <Typography variant="caption" color="text.secondary">{[c.caseType, c.onList ? "on the follow-up list" : null, c.inApp ? null : "not in Collections"].filter(Boolean).join(" · ")}</Typography>
                              </TableCell>
                              <TableCell><Dots c={c} /></TableCell>
                              <TableCell sx={{ whiteSpace: "nowrap" }}>{shortDate(c.last)}</TableCell>
                              <TableCell><SourceChip src={c.lastSrc} /><Typography variant="caption" color="text.secondary" display="block">{c.method === "ACH" ? "Bank" : "Card"}</Typography></TableCell>
                              <TableCell>{since}</TableCell>
                              <TableCell align="right" sx={{ fontWeight: 800 }}>{c.owes ? money(c.owes) : c.owes === 0 ? "—" : ""}</TableCell>
                            </TableRow>
                            <TableRow>
                              <TableCell colSpan={7} sx={{ py: 0, bgcolor: isOpen ? alpha(theme.palette.primary.main, 0.03) : "transparent" }}>
                                <Collapse in={isOpen} unmountOnExit>
                                  <Stack direction={{ xs: "column", md: "row" }} spacing={2} alignItems={{ md: "center" }} sx={{ py: 1.5 }}>
                                    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ flex: 1 }}>
                                      {c.tries.map((t, i) => (
                                        <React.Fragment key={i}>
                                          {i > 0 && <Typography color="text.disabled">→</Typography>}
                                          <Stack spacing={0.5}>
                                            <Box sx={{ px: 1, py: 0.25, borderRadius: 1.5, fontSize: 12, fontWeight: 800, color: "error.main", bgcolor: alpha(theme.palette.error.main, 0.08) }}>✕ {money(t.a)} · {shortDate(t.d)}</Box>
                                            <Box><SourceChip src={t.src} /></Box>
                                            {t.note && <Typography variant="caption" color="text.secondary" sx={{ fontStyle: "italic", maxWidth: 220 }}>“{t.note}”</Typography>}
                                          </Stack>
                                        </React.Fragment>
                                      ))}
                                      {c.paid && <>
                                        <Typography color="text.disabled">→</Typography>
                                        <Box sx={{ px: 1, py: 0.25, borderRadius: 1.5, fontSize: 12, fontWeight: 800, color: "success.dark", bgcolor: alpha(theme.palette.success.main, 0.1) }}>✓ {money(c.paid.a)} · {shortDate(c.paid.d)}</Box>
                                      </>}
                                    </Stack>
                                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                                      {c.phone && <Button size="small" variant="contained" color="success" startIcon={<PhoneRounded />} href={`tel:${c.phone}`}>Call {c.phone}</Button>}
                                      {editor && c.clientId && <Button size="small" variant="outlined" onClick={() => { setLogFor(c); setOutcome(OUTCOMES[0]); setNote(""); }}>Log outcome</Button>}
                                      {c.clientId
                                        ? <Button size="small" variant="outlined" component={RouterLink} to={`/client/${c.clientId}`}>Profile</Button>
                                        : <Button size="small" variant="outlined" href={MYCASE_CASE + c.caseId} target="_blank" rel="noopener noreferrer">Open in MyCase</Button>}
                                    </Stack>
                                  </Stack>
                                </Collapse>
                              </TableCell>
                            </TableRow>
                          </React.Fragment>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
                <TablePagination component="div" count={rows.length} page={page} onPageChange={(_, p) => setPage(p)} rowsPerPage={perPage}
                  onRowsPerPageChange={(e) => { setPerPage(Number(e.target.value)); setPage(0); }} rowsPerPageOptions={[25, 50, 100]} />
              </>
            )}
          </Card>
        </Box>

        {/* What stands out */}
        <Box sx={{ position: { lg: "sticky" }, top: { lg: 88 } }}>
          <Side title={isCurrent ? "This month" : monthLabel(ym, "long")}>
            <Stack direction="row" spacing={1.75} alignItems="center">
              <Ring value={k.clients ? k.recovered / k.clients : 0} size={86} stroke={9} color={theme.palette.success.main} track={alpha(theme.palette.primary.main, 0.08)} label={`${k.clients ? Math.round((k.recovered / k.clients) * 100) : 0}%`} />
              <Box>
                <Typography sx={{ font: `700 21px ${FONT_HEADING}` }}>{k.recovered} paid later</Typography>
                <Typography variant="caption" color="text.secondary" fontWeight={700}>{k.open} not paid since{k.openOwes ? ` · they owe ${money(k.openOwes)}` : ""}</Typography>
              </Box>
            </Stack>
          </Side>
          <Side title="What stands out">
            {[
              [k.repeat, "error.main", <>clients failed <b>more than once</b>: the card is likely expired or blocked. Call these first.</>],
              [k.avgDays ?? "—", "text.primary", <>days on average from the last failed try to a payment, when they do pay.</>],
              [`${k.busiestShare}%`, "warning.main", <>of failed tries were on <b>{busiestDays}</b>.</>],
              ...(k.notContacted ? [[k.notContacted, "error.main", <>clients not paid since have <b>no call logged</b> after the failure.</>]] : []),
            ].map(([n, color, text], i) => (
              <Stack key={i} direction="row" spacing={1.5} sx={{ py: 1, borderTop: i ? 1 : 0, borderColor: "divider" }}>
                <Typography sx={{ font: `700 20px ${FONT_HEADING}`, minWidth: 48, color }}>{n}</Typography>
                <Typography variant="body2">{text}</Typography>
              </Stack>
            ))}
          </Side>
          <Side title="How the tries were made">
            <Box sx={{ display: "flex", height: 10, borderRadius: 99, overflow: "hidden", gap: "2px", mb: 1 }}>
              {Object.entries(k.bySource).map(([s, n]) => <Box key={s} sx={{ flex: n, bgcolor: SOURCES[s].color }} />)}
            </Box>
            {Object.entries(k.bySource).map(([s, n]) => (
              <Stack key={s} direction="row" justifyContent="space-between" alignItems="center" sx={{ py: 0.5 }}>
                <SourceChip src={s} />
                <Typography variant="body2" fontWeight={800}>{n} · {Math.round((n / srcTotal) * 100)}%</Typography>
              </Stack>
            ))}
            <Typography variant="caption" color="text.secondary" fontWeight={700} display="block" sx={{ mt: 0.75 }}>
              A guess: MyCase doesn't say. A note from the client = online; the 15th = likely autopay; other days = likely the firm.
            </Typography>
          </Side>
          <Side title="Card or bank">
            <Box sx={{ display: "flex", height: 10, borderRadius: 99, overflow: "hidden", gap: "2px", mb: 1 }}>
              <Box sx={{ flex: k.card || 0.0001, bgcolor: "primary.main" }} />
              <Box sx={{ flex: k.ach || 0.0001, bgcolor: "#C9961A" }} />
            </Box>
            <Typography variant="caption" color="text.secondary" fontWeight={700}>{k.card} card · {k.ach} bank (ACH). MyCase doesn't say why a payment failed: ask on the call.</Typography>
          </Side>
          <Side title="Failed refunds (billing)" accent="#B86E00">
            {m.refunds.length === 0 ? (
              <Typography variant="body2" color="text.secondary">None this month.</Typography>
            ) : m.refunds.map((r) => (
              <Stack key={r.caseId} direction="row" justifyContent="space-between" alignItems="center" sx={{ py: 0.5 }}>
                <Box sx={{ minWidth: 0 }}>
                  {r.clientId
                    ? <MuiLink component={RouterLink} to={`/client/${r.clientId}`} variant="body2" fontWeight={800} underline="hover">{r.name}</MuiLink>
                    : <MuiLink href={MYCASE_CASE + r.caseId} target="_blank" rel="noopener noreferrer" variant="body2" fontWeight={800} underline="hover">{r.name}</MuiLink>}
                  <Typography variant="caption" color="text.secondary" display="block">
                    {r.count > 1 ? `${r.count} refunds · ` : ""}{r.tries} {r.tries === 1 ? "try" : "tries"} · last {shortDate(r.last)}
                  </Typography>
                </Box>
                <Typography variant="body2" fontWeight={800}>{money(r.amount)}</Typography>
              </Stack>
            ))}
            {m.refunds.length > 0 && <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>MyCase couldn't send these refunds back. Check them in MyCase.</Typography>}
          </Side>
          {k.notInApp > 0 && <Alert severity="info" variant="outlined" sx={{ mb: 1.5 }}>{k.notInApp} of these clients aren't in Collections yet (their case is waiting in Case Setup or not linked).</Alert>}
        </Box>
      </Box>

      {/* Log a call outcome */}
      <Dialog open={!!logFor} onClose={() => !busy && setLogFor(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Log outcome · {logFor && logFor.name}</DialogTitle>
        <DialogContent>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 0.5, mb: 2 }}>
            {OUTCOMES.map((o) => <Chip key={o} label={o} onClick={() => setOutcome(o)} color={outcome === o ? "primary" : "default"} variant={outcome === o ? "filled" : "outlined"} sx={{ fontWeight: 800 }} />)}
          </Stack>
          <TextField fullWidth size="small" label="Note (optional)" placeholder={outcome === "Will pay on a date" ? "e.g. Friday Dec 5, $500" : ""} value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} />
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>Saved in the client's log as a follow-up call, so it counts as their last contact everywhere.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setLogFor(null)} disabled={busy}>Cancel</Button>
          <Button variant="contained" onClick={saveLog} disabled={busy || (outcome === "Other" && !note.trim())}>{busy ? "Saving…" : "Save"}</Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!toast} autoHideDuration={3500} onClose={() => setToast(null)} message={toast} anchorOrigin={{ vertical: "bottom", horizontal: "center" }} />
    </Box>
  );
}
