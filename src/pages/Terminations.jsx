// src/pages/Terminations.jsx
// Terminations (replaces the Slack channel "attorney reviewed terminations"). Attorneys
// submit the client and the reason; billing works each one through the steps (refund,
// client contacted, letter, case packet, refund provided) and completes it, which closes
// the client in Collections. Math and steps: src/billing/terminations.js. Work done comes
// from MyCase time entries (functions terminationWorkDone → /feed/case-work).
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert, Autocomplete, Box, Button, Card, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton,
  Link, MenuItem, Stack, Tab, Tabs, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import AddRounded from "@mui/icons-material/AddRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import CheckRounded from "@mui/icons-material/CheckRounded";
import DownloadRounded from "@mui/icons-material/DownloadRounded";
import OpenInNewRounded from "@mui/icons-material/OpenInNewRounded";
import CloudDownloadRounded from "@mui/icons-material/CloudDownloadRounded";
import { Link as RouterLink } from "react-router-dom";
import { addDoc, collection, deleteField, doc, getDoc, limit, onSnapshot, orderBy, query, serverTimestamp, updateDoc } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { saveAs } from "file-saver";
import db, { app } from "../firebase";
import { useAuth } from "../auth/useAuth";
import { getActor } from "../auth/actor";
import { useBook } from "../data/BookProvider";
import { money } from "../billing/portfolio";
import { parseDate, todayYMD } from "../utils/dates";
import { withMyCasePayments, caseIdOf } from "../billing/mycaseOverlay";
import {
  REASONS, PACKET_CHOICES, STEP_LABELS, CONTACT_WAYS, SEND_WAYS, PACKET_WAYS, REFUND_WAYS, BOARD, LETTER_TEMPLATES,
  paidOnCase, refundFigures, stepsFor, isStepDone, stageOf, daysSince, letterTemplateFor, letterValues, missedMonthsText,
} from "../billing/terminations";
import { planRows, monthName } from "../ClientDashboard/ProfileOverview";
import { generateFilledLetterBlob } from "../ClientDashboard/letters/_helpers/generateFilledLetterBlob";
import { saveLetterMetadata } from "../ClientDashboard/letters/_helpers/history";
import { displayPhone } from "../billing/contact";
import { PageHeader, Empty } from "../ui/kit";

const MYCASE = "https://law-firm-of-moumita-rahman-pllc.mycase.com/court_cases/";
const todayYmd = () => todayYMD();
// parseDate reads "YYYY-MM-DD" as a local date (new Date() would show the day before in New York).
const shortDate = (v) => {
  const d = parseDate(v);
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
};
const stamp = () => ({ at: todayYmd(), by: getActor().name });

function useTerminations() {
  const [list, setList] = useState(null);
  useEffect(() => {
    const q = query(collection(db, "terminations"), orderBy("submittedAt", "desc"), limit(500));
    return onSnapshot(q, (s) => setList(s.docs.map((d) => ({ id: d.id, ...d.data() }))), (e) => {
      console.error(e);
      setList([]);
    });
  }, []);
  return list;
}

export default function Terminations() {
  const theme = useTheme();
  const { canEdit, isEditorOrHigher } = useAuth();
  const canSubmit = canEdit("terminations");
  const canWork = canSubmit && isEditorOrHigher();
  const list = useTerminations();
  const [tab, setTab] = useState("open");
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);

  const open = useMemo(() => (list || []).filter((t) => t.status === "open"), [list]);
  const closed = useMemo(() => (list || []).filter((t) => t.status === tab), [list, tab]);
  const current = (list || []).find((t) => t.id === openId) || null;

  return (
    <Box>
      <PageHeader
        title="Terminations"
        subtitle="Attorneys submit the client and the reason. Billing calculates the refund, contacts the client, sends the letter and the case packet, provides the refund and completes it."
        actions={canSubmit ? <Button variant="contained" startIcon={<AddRounded />} onClick={() => setAdding(true)}>New termination</Button> : null}
      />
      <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
        <Tab value="open" label={`Open (${open.length})`} />
        <Tab value="done" label={`Done (${(list || []).filter((t) => t.status === "done").length})`} />
        <Tab value="cancelled" label="Cancelled" />
      </Tabs>

      {list === null ? (
        <Typography color="text.secondary">Loading…</Typography>
      ) : tab === "open" ? (
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: `repeat(${BOARD.length}, minmax(170px, 1fr))` }, gap: 1.5, overflowX: "auto" }}>
          {BOARD.map((col) => {
            const cards = open.filter((t) => stageOf(t) === col.key);
            return (
              <Box key={col.key} sx={{ bgcolor: alpha(theme.palette.text.primary, 0.03), border: 1, borderColor: "divider", borderRadius: 3, p: 1.25, minHeight: { md: 360 } }}>
                <Stack direction="row" justifyContent="space-between" sx={{ px: 0.5, mb: 1 }}>
                  <Typography variant="overline" color="text.secondary" fontWeight={800}>{col.title}</Typography>
                  <Typography variant="overline" color="text.secondary">{cards.length}</Typography>
                </Stack>
                {cards.map((t) => <BoardCard key={t.id} t={t} onClick={() => setOpenId(t.id)} />)}
              </Box>
            );
          })}
        </Box>
      ) : closed.length ? (
        <Card variant="outlined">
          {closed.map((t, i) => (
            <Box key={t.id}>
              {i > 0 && <Divider />}
              <Stack direction="row" spacing={2} alignItems="center" sx={{ px: 2, py: 1.25, cursor: "pointer", "&:hover": { bgcolor: "action.hover" } }} onClick={() => setOpenId(t.id)}>
                <Typography fontWeight={800} sx={{ flex: 1 }}>{t.clientName}</Typography>
                <Typography variant="body2" color="text.secondary">{t.reason}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ minWidth: 130, textAlign: "right" }}>
                  {t.steps?.refund ? (Number(t.steps.refund.amount) > 0 ? `Refund ${money(t.steps.refund.amount)}` : "No refund") : ""}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ minWidth: 90, textAlign: "right" }}>{shortDate(t.completedAt || t.cancelledAt)}</Typography>
              </Stack>
            </Box>
          ))}
        </Card>
      ) : (
        <Empty title={tab === "done" ? "No completed terminations yet" : "Nothing cancelled"} />
      )}

      {adding && <NewTermination onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); setOpenId(id); }} />}
      {current && <TerminationDialog t={current} canWork={canWork} onClose={() => setOpenId(null)} />}
    </Box>
  );
}

function BoardCard({ t, onClick }) {
  const theme = useTheme();
  const days = daysSince(t.submittedAt);
  const r = t.steps?.refund;
  return (
    <Card variant="outlined" onClick={onClick} sx={{ p: 1.25, mb: 1, cursor: "pointer", borderRadius: 2.5, "&:hover": { borderColor: "primary.main" } }}>
      <Typography fontWeight={800} fontSize={13} noWrap>{t.clientName}</Typography>
      <Typography variant="caption" color="text.secondary" component="div" noWrap>
        {t.reason}{r ? ` · ${Number(r.amount) > 0 ? money(r.amount) : "$0"}` : ""}
      </Typography>
      <Typography variant="caption" fontWeight={800} sx={{ color: days > 7 ? theme.palette.error.main : "text.secondary" }}>
        {days} {days === 1 ? "day" : "days"}
      </Typography>
    </Card>
  );
}

/* --------------------------------- new termination --------------------------------- */

function NewTermination({ onClose, onCreated }) {
  const { user } = useAuth();
  const { rows, ready } = useBook();
  const [client, setClient] = useState(null);
  const [reason, setReason] = useState("Non-payment");
  const [details, setDetails] = useState("");
  const [packet, setPacket] = useState("billing");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const options = useMemo(() => (rows || []).filter((r) => String(r.status || "active").toLowerCase() !== "closed"), [rows]);

  const submit = async () => {
    if (!client) return setErr("Choose the client.");
    if (!details.trim()) return setErr("Say what happened, for billing and the letter.");
    setSaving(true);
    setErr("");
    try {
      const ref = await addDoc(collection(db, "terminations"), {
        clientId: client.id,
        clientName: client.name || client.clientName || "",
        caseType: client.caseType && client.caseType !== "—" ? client.caseType : "",
        caseTitle: client.caseTitle || "",
        reason,
        details: details.trim(),
        packet,
        status: "open",
        steps: {},
        submittedAt: serverTimestamp(),
        submittedBy: { uid: user.uid, name: getActor().name },
      });
      onCreated(ref.id);
    } catch (e) {
      console.error(e);
      setErr(e.message || "Could not submit.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>New termination</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>For attorneys. Billing takes it from here.</Typography>
        <Stack spacing={2}>
          <Autocomplete
            options={options}
            loading={!ready}
            value={client}
            onChange={(_, v) => setClient(v)}
            getOptionLabel={(o) => `${o.name || o.clientName || ""}${o.caseType && o.caseType !== "—" ? ` · ${o.caseType}` : ""}`}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            renderInput={(p) => <TextField {...p} label="Client" autoFocus />}
          />
          <TextField select label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((r) => <MenuItem key={r} value={r}>{r}</MenuItem>)}
          </TextField>
          <TextField label="Details" value={details} onChange={(e) => setDetails(e.target.value)} multiline minRows={3} placeholder="What happened, warnings sent, anything billing should know" />
          <TextField select label="Case packet" value={packet} onChange={(e) => setPacket(e.target.value)}>
            {PACKET_CHOICES.map((p) => <MenuItem key={p.value} value={p.value}>{p.label}</MenuItem>)}
          </TextField>
          {err && <Alert severity="error">{err}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={submit} disabled={saving}>{saving ? "Submitting…" : "Submit"}</Button>
      </DialogActions>
    </Dialog>
  );
}

/* ------------------------------------- detail ------------------------------------- */

function useClient(id) {
  const [c, setC] = useState(null);
  useEffect(() => {
    let live = true;
    if (!id) return undefined;
    getDoc(doc(db, "clients", id)).then((s) => live && setC(s.exists() ? { id: s.id, ...s.data() } : false)).catch(() => live && setC(false));
    return () => { live = false; };
  }, [id]);
  return c;
}

function TerminationDialog({ t, canWork, onClose }) {
  const client = useClient(t.clientId);
  const billing = useMemo(() => (client ? withMyCasePayments(client, []) : null), [client]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const stage = stageOf(t);
  const steps = stepsFor(t);
  const caseId = client ? caseIdOf(client) : null;

  const save = async (patch) => {
    setErr("");
    setBusy(true);
    try {
      await updateDoc(doc(db, "terminations", t.id), patch);
    } catch (e) {
      console.error(e);
      setErr(e.message || "Could not save.");
    } finally {
      setBusy(false);
    }
  };
  const undo = (key) => save({ [`steps.${key}`]: deleteField() });

  const complete = async () => {
    if (!window.confirm(`Complete the termination of ${t.clientName}? This closes the client in Collections.`)) return;
    setErr("");
    setBusy(true);
    try {
      if (client) {
        await updateDoc(doc(db, "clients", t.clientId), {
          status: "closed", closedAt: serverTimestamp(), closedBy: getActor().name, closedReason: `Terminated: ${t.reason}`, terminationId: t.id,
        });
      }
      await updateDoc(doc(db, "terminations", t.id), { status: "done", completedAt: serverTimestamp(), completedBy: getActor().name });
    } catch (e) {
      console.error(e);
      setErr(e.message || "Could not complete.");
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    const why = window.prompt("Why is this termination cancelled? (for example, the client paid)");
    if (why === null) return;
    await save({ status: "cancelled", cancelledAt: serverTimestamp(), cancelledBy: getActor().name, cancelReason: why });
  };
  const reopen = () => save({ status: "open", completedAt: deleteField(), completedBy: deleteField(), cancelledAt: deleteField(), cancelledBy: deleteField(), cancelReason: deleteField() });

  const stepProps = { t, canWork: canWork && t.status === "open", busy, save, undo };
  const n = (key) => steps.indexOf(key) + 1;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" scroll="paper">
      <DialogTitle sx={{ pr: 6 }}>
        <Typography variant="overline" color="text.secondary" component="div">
          Termination · submitted {shortDate(t.submittedAt)} by {t.submittedBy?.name || "—"}
        </Typography>
        <Typography variant="h5" component="div">{t.clientName}</Typography>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 0.5 }} flexWrap="wrap" useFlexGap>
          {t.caseType && <Typography variant="body2" color="text.secondary">{t.caseType}</Typography>}
          <Link component={RouterLink} to={`/client/${t.clientId}`} variant="body2">client profile</Link>
          {caseId && <Link href={`${MYCASE}${caseId}`} target="_blank" rel="noreferrer" variant="body2">MyCase <OpenInNewRounded sx={{ fontSize: 13, verticalAlign: "-2px" }} /></Link>}
          {t.status !== "open" && <Chip size="small" label={t.status === "done" ? `Completed ${shortDate(t.completedAt)}` : `Cancelled: ${t.cancelReason || ""}`} />}
        </Stack>
        <IconButton onClick={onClose} sx={{ position: "absolute", right: 12, top: 12 }} aria-label="Close"><CloseRounded /></IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Box sx={{ mb: 2 }}>
          <Typography variant="overline" color="text.secondary">Reason (attorney)</Typography>
          <Stack direction="row" spacing={1} sx={{ mb: 0.5 }}><Chip size="small" color="secondary" label={t.reason} />
            <Chip size="small" variant="outlined" label={PACKET_CHOICES.find((p) => p.value === t.packet)?.label || "Case packet"} /></Stack>
          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{t.details}</Typography>
        </Box>
        {client === false && <Alert severity="warning" sx={{ mb: 2 }}>This client is no longer in Collections.</Alert>}
        {err && <Alert severity="error" sx={{ mb: 2 }}>{err}</Alert>}
        <Stack spacing={1.25}>
          <RefundStep n={n("refund")} {...stepProps} billing={billing} clientId={t.clientId} />
          <ContactStep n={n("contacted")} {...stepProps} />
          <LetterStep n={n("letter")} {...stepProps} client={billing} />
          {steps.includes("packet") && <PacketStep n={n("packet")} {...stepProps} />}
          {steps.includes("refundPaid") && <RefundPaidStep n={n("refundPaid")} {...stepProps} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        {canWork && t.status === "open" && <Button color="inherit" onClick={cancel} disabled={busy}>Cancel termination</Button>}
        {canWork && t.status !== "open" && <Button color="inherit" onClick={reopen} disabled={busy}>Reopen</Button>}
        <Box sx={{ flex: 1 }} />
        {t.status === "open" && (
          <Typography variant="caption" color="text.secondary" sx={{ mr: 1, maxWidth: 360, textAlign: "right" }}>
            {stage === "ready" ? "Completing closes the client in Collections." : `Next: ${STEP_LABELS[stage]}`}
          </Typography>
        )}
        {canWork && t.status === "open" && (
          <Button variant="contained" onClick={complete} disabled={busy || stage !== "ready"}>Complete termination</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function Step({ n, title, done, doneText, canUndo, onUndo, children }) {
  const theme = useTheme();
  return (
    <Box sx={{ border: 1, borderColor: done ? "transparent" : "divider", bgcolor: done ? alpha(theme.palette.success.main, 0.1) : "transparent", borderRadius: 3, px: 2, py: 1.5 }}>
      <Stack direction="row" spacing={1.25} alignItems="center">
        <Box sx={{ width: 24, height: 24, borderRadius: "50%", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, flexShrink: 0,
          border: 2, borderColor: done ? "success.main" : "divider", bgcolor: done ? "success.main" : "transparent", color: done ? "#fff" : "text.secondary" }}>
          {done ? <CheckRounded sx={{ fontSize: 16 }} /> : n}
        </Box>
        <Typography fontWeight={800} sx={{ flex: 1 }}>{title}</Typography>
        {done && <Typography variant="body2" color="text.secondary">{doneText}</Typography>}
        {done && canUndo && <Button size="small" color="inherit" onClick={onUndo}>Undo</Button>}
      </Stack>
      {children && <Box sx={{ mt: 1.25, pl: { sm: 4.5 } }}>{children}</Box>}
    </Box>
  );
}

const Row = ({ label, value, strong }) => (
  <>
    <Typography variant="body2" fontWeight={strong ? 800 : 400} fontSize={strong ? 15 : undefined}>{label}</Typography>
    <Typography variant="body2" fontWeight={strong ? 800 : 600} fontSize={strong ? 15 : undefined} textAlign="right">{value}</Typography>
  </>
);

function RefundStep({ n, t, canWork, busy, save, undo, billing, clientId }) {
  const done = t.steps?.refund;
  const paidNow = billing ? paidOnCase(billing) : 0;
  const [work, setWork] = useState(null); // from MyCase
  const [typed, setTyped] = useState({ work: "", hours: "", expenses: "" });
  const [paid, setPaid] = useState("");
  const [override, setOverride] = useState("");
  const [why, setWhy] = useState("");
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState("");

  const fetchWork = async () => {
    setLoading(true);
    setNote("");
    try {
      const r = await httpsCallable(getFunctions(app), "terminationWorkDone", { timeout: 60000 })({ clientId });
      setWork(r.data);
    } catch (e) {
      console.error(e);
      setNote(e.code === "functions/unavailable" || e.code === "functions/not-found" || e.code === "functions/internal"
        ? "MyCase time entries are not available here yet. Type the work done from MyCase below."
        : e.message || "Could not read MyCase.");
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <Step n={n} title={STEP_LABELS.refund} done doneText={`${done.by} · ${shortDate(done.at)}`} canUndo={canWork} onUndo={() => undo("refund")}>
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 0.5, maxWidth: 520 }}>
          <Row label="Paid on this case (MyCase)" value={money(done.paid)} />
          <Row label={`Work done (${done.source === "mycase" ? "MyCase time entries" : "typed"}, ${done.hours || 0} h)`} value={`− ${money(done.work)}`} />
          {Number(done.expenses) > 0 && <Row label="Expenses" value={`− ${money(done.expenses)}`} />}
          <Box sx={{ gridColumn: "1 / -1", borderTop: 1, borderColor: "divider", my: 0.5 }} />
          <Row strong label={Number(done.owed) > 0 && !(Number(done.amount) > 0) ? `No refund (work exceeds paid by ${money(done.owed)})` : "Refund due"} value={money(done.amount)} />
        </Box>
        {done.byActivity?.length > 0 && (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.75 }}>
            {done.byActivity.slice(0, 5).map((a) => `${a.activity.toLowerCase()} ${a.hours} h`).join(" · ")}
          </Typography>
        )}
        {done.override != null && <Typography variant="caption" color="warning.main" component="div">Changed from {money(done.calculated)}: {done.overrideReason}</Typography>}
      </Step>
    );
  }

  const src = work ? { work: work.amount, hours: work.hours, expenses: work.expenses } : { work: Number(typed.work) || 0, hours: Number(typed.hours) || 0, expenses: Number(typed.expenses) || 0 };
  const paidUsed = paid === "" ? paidNow : Number(paid) || 0;
  const fig = refundFigures({ paid: paidUsed, work: src.work, expenses: src.expenses, override: override === "" ? null : override });
  const ready = work || typed.work !== "";
  const submit = () => {
    if (override !== "" && !why.trim()) return setNote("Say why the refund is changed.");
    return save({
      "steps.refund": {
        ...stamp(), source: work ? "mycase" : "typed", paid: fig.paid, work: fig.work, hours: src.hours, expenses: fig.expenses,
        calculated: fig.calculated, owed: fig.owed, amount: fig.amount,
        override: override === "" ? null : fig.amount, overrideReason: override === "" ? "" : why.trim(),
        byActivity: work?.byActivity || [], paidTyped: paid !== "",
      },
    });
  };

  return (
    <Step n={n} title={STEP_LABELS.refund}>
      {!canWork ? <Typography variant="body2" color="text.secondary">Billing calculates it: amount paid minus the work done in MyCase.</Typography> : (
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Button size="small" variant="outlined" startIcon={<CloudDownloadRounded />} onClick={fetchWork} disabled={loading}>{loading ? "Reading MyCase…" : "Get work done from MyCase"}</Button>
            {work && <Typography variant="body2" color="text.secondary">{work.entries} billable entries, {work.hours} h{work.firstDate ? `, ${work.firstDate} to ${work.lastDate}` : ""}</Typography>}
          </Stack>
          {note && <Alert severity="info">{note}</Alert>}
          {!work && (
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
              <TextField size="small" label="Work done ($)" type="number" value={typed.work} onChange={(e) => setTyped({ ...typed, work: e.target.value })} />
              <TextField size="small" label="Hours" type="number" value={typed.hours} onChange={(e) => setTyped({ ...typed, hours: e.target.value })} />
              <TextField size="small" label="Expenses ($)" type="number" value={typed.expenses} onChange={(e) => setTyped({ ...typed, expenses: e.target.value })} />
            </Stack>
          )}
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 0.5, maxWidth: 520 }}>
            <Row label="Paid on this case (MyCase, without the $150 consultation)" value={money(fig.paid)} />
            <Row label={`Work done (${src.hours || 0} h)`} value={`− ${money(fig.work)}`} />
            <Row label="Expenses" value={`− ${money(fig.expenses)}`} />
            <Box sx={{ gridColumn: "1 / -1", borderTop: 1, borderColor: "divider", my: 0.5 }} />
            <Row strong label={fig.owed > 0 ? `Refund due (work exceeds paid by ${money(fig.owed)})` : "Refund due"} value={money(fig.calculated)} />
          </Box>
          {work?.byActivity?.length > 0 && (
            <Typography variant="caption" color="text.secondary">{work.byActivity.slice(0, 6).map((a) => `${a.activity.toLowerCase()} ${a.hours} h (${money(a.amount)})`).join(" · ")}</Typography>
          )}
          <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
            <TextField size="small" label="Paid (change)" type="number" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder={String(paidNow)} helperText="Leave blank to use MyCase" />
            <TextField size="small" label="Refund (change)" type="number" value={override} onChange={(e) => setOverride(e.target.value)} helperText="Leave blank to use the calculation" />
            {override !== "" && <TextField size="small" label="Why" value={why} onChange={(e) => setWhy(e.target.value)} sx={{ flex: 1 }} />}
          </Stack>
          <Box><Button variant="contained" onClick={submit} disabled={busy || !ready}>Save refund {money(fig.amount)}</Button></Box>
        </Stack>
      )}
    </Step>
  );
}

function ContactStep({ n, t, canWork, busy, save, undo }) {
  const done = t.steps?.contacted;
  const [how, setHow] = useState("Call");
  const [text, setText] = useState("");
  if (done) return <Step n={n} title={STEP_LABELS.contacted} done doneText={`${shortDate(done.at)} · ${done.how.toLowerCase()}${done.note ? ` · ${done.note}` : ""}`} canUndo={canWork} onUndo={() => undo("contacted")} />;
  return (
    <Step n={n} title={STEP_LABELS.contacted}>
      {canWork && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }}>
          <ToggleButtonGroup size="small" exclusive value={how} onChange={(_, v) => v && setHow(v)}>
            {CONTACT_WAYS.map((w) => <ToggleButton key={w} value={w}>{w}</ToggleButton>)}
          </ToggleButtonGroup>
          <TextField size="small" label="Note" value={text} onChange={(e) => setText(e.target.value)} sx={{ flex: 1 }} placeholder="told about the refund" />
          <Button variant="contained" onClick={() => save({ "steps.contacted": { ...stamp(), how, note: text.trim() } })} disabled={busy}>Mark contacted</Button>
        </Stack>
      )}
    </Step>
  );
}

function LetterStep({ n, t, canWork, busy, save, undo, client }) {
  const done = t.steps?.letter;
  const refund = t.steps?.refund;
  const [kind, setKind] = useState(null);
  const [via, setVia] = useState("Email + mail");
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);
  const tpl = kind || letterTemplateFor(refund);

  useEffect(() => {
    if (!client || form) return;
    const rows = (() => {
      try {
        return planRows(client).rows.map((r) => ({ ...r, label: monthName(r.ym, true) }));
      } catch {
        return [];
      }
    })();
    const phone = (client.mycasePhones || client.phones || [])[0];
    setForm({
      clientName: t.clientName || "",
      clientAddress: client.address || client.mailingAddress || "",
      clientCityStateZip: client.cityStateZip || "",
      clientPhone: phone ? displayPhone(phone) : client.phone || "",
      clientEmail: client.email || "",
      caseType: t.caseType || client.caseType || "",
      retainerDate: client.retainerDate || "",
      missedDates: missedMonthsText(rows),
      warningDate: "",
    });
  }, [client, form, t]);

  if (done) return <Step n={n} title={STEP_LABELS.letter} done doneText={`${LETTER_TEMPLATES[done.template]?.label || ""} · ${done.via} · ${shortDate(done.at)}`} canUndo={canWork} onUndo={() => undo("letter")} />;
  if (!canWork) return <Step n={n} title={STEP_LABELS.letter} />;
  if (!refund) return <Step n={n} title={STEP_LABELS.letter}><Typography variant="body2" color="text.secondary">Calculate the refund first: the letter uses its figures.</Typography></Step>;

  const f = form || {};
  const set = (k) => (e) => setForm({ ...f, [k]: e.target.value });
  const download = async () => {
    setMsg(null);
    try {
      const res = await fetch(LETTER_TEMPLATES[tpl].file);
      if (!res.ok) throw new Error(`Template not found (${res.status})`);
      const values = letterValues({ termination: t, client, form: f });
      const blob = await generateFilledLetterBlob(await res.arrayBuffer(), values);
      const filename = `${(t.clientName || "client").replace(/[^A-Za-z0-9]+/g, "_")}_Termination_${todayYmd()}.docx`;
      saveAs(blob, filename);
      saveLetterMetadata(t.clientId, { type: "Termination Letter", subType: LETTER_TEMPLATES[tpl].label, filename, terminationId: t.id, refundAmount: Number(refund.amount) || 0, agentName: getActor().name }).catch(() => {});
      setMsg({ type: "success", text: "Letter downloaded. Check it, send it, then mark it sent." });
    } catch (e) {
      console.error(e);
      setMsg({ type: "error", text: e.message || "Could not make the letter." });
    }
  };
  const fields = [
    ["clientName", "Client name"], ["clientEmail", "Email"], ["clientAddress", "Street address"], ["clientCityStateZip", "City, state ZIP"],
    ["clientPhone", "Phone"], ["caseType", "Case type"], ["retainerDate", "Retainer signed (date)"],
    ...(tpl === "none" ? [["missedDates", "Missed payments"], ["warningDate", "Warning letter sent (date)"]] : []),
  ];

  return (
    <Step n={n} title="Termination letter">
      <Stack spacing={1.5}>
        <ToggleButtonGroup size="small" exclusive value={tpl} onChange={(_, v) => v && setKind(v)}>
          {Object.entries(LETTER_TEMPLATES).map(([k, v]) => <ToggleButton key={k} value={k}>{v.label}</ToggleButton>)}
        </ToggleButtonGroup>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
          {fields.map(([k, label]) => <TextField key={k} size="small" label={label} value={f[k] || ""} onChange={set(k)} />)}
        </Box>
        <Typography variant="caption" color="text.secondary">
          Filled in for you: today's date and the refund figures (paid {money(refund.paid)}, work {money(refund.work)}, {refund.hours || 0} h, expenses {money(refund.expenses)}, refund {money(refund.amount)}{Number(refund.owed) > 0 ? `, owed ${money(refund.owed)}` : ""}).
        </Typography>
        {msg && <Alert severity={msg.type}>{msg.text}</Alert>}
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }}>
          <Button variant="outlined" startIcon={<DownloadRounded />} onClick={download}>Download Word</Button>
          <Box sx={{ flex: 1 }} />
          <ToggleButtonGroup size="small" exclusive value={via} onChange={(_, v) => v && setVia(v)}>
            {SEND_WAYS.map((w) => <ToggleButton key={w} value={w}>{w}</ToggleButton>)}
          </ToggleButtonGroup>
          <Button variant="contained" onClick={() => save({ "steps.letter": { ...stamp(), template: tpl, via } })} disabled={busy}>Mark letter sent</Button>
        </Stack>
      </Stack>
    </Step>
  );
}

function PacketStep({ n, t, canWork, busy, save, undo }) {
  const done = t.steps?.packet;
  const [via, setVia] = useState("Email");
  if (done && isStepDone(t, "packet")) {
    return <Step n={n} title={STEP_LABELS.packet} done doneText={done.applies ? `${done.via} · ${shortDate(done.at)}` : "not needed"} canUndo={canWork} onUndo={() => undo("packet")} />;
  }
  return (
    <Step n={n} title={<>Case packet {t.packet === "send" ? <Chip size="small" label="Applies" sx={{ ml: 1 }} /> : <Chip size="small" variant="outlined" label="Billing decides" sx={{ ml: 1 }} />}</>}>
      {canWork && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }}>
          <ToggleButtonGroup size="small" exclusive value={via} onChange={(_, v) => v && setVia(v)}>
            {PACKET_WAYS.map((w) => <ToggleButton key={w} value={w}>{w}</ToggleButton>)}
          </ToggleButtonGroup>
          <Box sx={{ flex: 1 }} />
          {t.packet !== "send" && <Button color="inherit" onClick={() => save({ "steps.packet": { ...stamp(), applies: false } })} disabled={busy}>Not needed</Button>}
          <Button variant="contained" onClick={() => save({ "steps.packet": { ...stamp(), applies: true, via } })} disabled={busy}>Mark packet sent</Button>
        </Stack>
      )}
    </Step>
  );
}

function RefundPaidStep({ n, t, canWork, busy, save, undo }) {
  const done = t.steps?.refundPaid;
  const due = Number(t.steps?.refund?.amount) || 0;
  const [method, setMethod] = useState("Refund in MyCase");
  if (done) return <Step n={n} title={STEP_LABELS.refundPaid} done doneText={`${money(done.amount)} · ${done.method} · ${shortDate(done.at)}`} canUndo={canWork} onUndo={() => undo("refundPaid")} />;
  return (
    <Step n={n} title={`${STEP_LABELS.refundPaid}${due ? ` · ${money(due)}` : ""}`}>
      {canWork && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }}>
          <ToggleButtonGroup size="small" exclusive value={method} onChange={(_, v) => v && setMethod(v)}>
            {REFUND_WAYS.map((w) => <ToggleButton key={w} value={w}>{w}</ToggleButton>)}
          </ToggleButtonGroup>
          <Box sx={{ flex: 1 }} />
          <Tooltip title={t.steps?.refund ? "" : "Calculate the refund first"}>
            <span><Button variant="contained" onClick={() => save({ "steps.refundPaid": { ...stamp(), method, amount: due } })} disabled={busy || !t.steps?.refund}>Mark refund provided</Button></span>
          </Tooltip>
        </Stack>
      )}
    </Step>
  );
}
