// src/ClientDashboard/CertificationControl.jsx
// U visa clients: they pay the initial payment, and the monthly plan only starts once the
// firm receives the U visa certification (the mail team tells billing). While
// `waitingCertification` is set, no installment is due (src/billing/ledger.js): they are
// not past due, not on Follow-ups and not in aging. "Certification received" picks the
// first due month and starts the plan from there.
//
// Shown on U visa clients (case type) and on anyone already waiting; editors and up.
import React, { useState } from "react";
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography,
} from "@mui/material";
import HourglassTopRounded from "@mui/icons-material/HourglassTopRounded";
import VerifiedRounded from "@mui/icons-material/VerifiedRounded";
import { doc, updateDoc, arrayUnion } from "firebase/firestore";
import db from "../firebase";
import { getActor } from "../auth/actor";
import { sortedPlans, planUpdates } from "../billing/plans";
import { isWaitingCertification } from "../billing/ledger";

const pad2 = (n) => String(n).padStart(2, "0");
const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
const todayYmd = () => { const d = new Date(); return `${ymOf(d)}-${pad2(d.getDate())}`; };
const nextMonth = () => { const d = new Date(); return ymOf(new Date(d.getFullYear(), d.getMonth() + 1, 1)); };
const monthLabel = (ym) => new Date(`${ym}-01T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });

export const isUVisa = (client) => /\bU[\s-]?VISA\b/i.test(String(client?.caseType || ""));

/** The updates that start the plan on `firstDueYm` (shared with tests). */
export function certificationReceivedUpdates(client, firstDueYm, who, at = new Date().toISOString()) {
  const firstDue = `${firstDueYm}-15`;
  const out = {
    waitingCertification: null,
    certification: { ...(client.waitingCertification || {}), receivedAt: at.slice(0, 10), recordedBy: who, firstDue },
    firstInstallmentDate: firstDue,
    expectedAnchor: null,
  };
  // A plan from MyCase starts on the same month (its schedule is rebuilt from the plan).
  const plans = sortedPlans(client);
  if (plans.length) {
    const first = plans[0];
    const moved = (client.plans || []).map((p) => (String(p.invoiceId) === String(first.invoiceId) ? { ...p, startDate: firstDue } : p));
    Object.assign(out, planUpdates(client, moved));
  }
  return out;
}

export default function CertificationControl({ client, setClient }) {
  const waiting = isWaitingCertification(client);
  const [dialog, setDialog] = useState(null); // "start" | "received"
  const [month, setMonth] = useState(nextMonth());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!waiting && !isUVisa(client)) return null;
  // Certification already received and the plan started: nothing left to do here.
  if (!waiting && client.certification && client.certification.receivedAt) return null;

  const save = async (updates, message) => {
    setBusy(true);
    setError("");
    try {
      const who = getActor();
      const at = new Date().toISOString();
      const all = { ...updates, updatedAt: at, lastChangeAt: at, lastActivity: "edited", communicationLogs: arrayUnion({ message, timestamp: at, user: who.name, userEmail: who.email }) };
      await updateDoc(doc(db, "clients", client.id), all);
      setClient((c) => ({ ...c, ...updates, updatedAt: at, communicationLogs: [...(c.communicationLogs || []), { message, timestamp: at, user: who.name }] }));
      setDialog(null);
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const startWaiting = () => {
    const who = getActor().name;
    save({ waitingCertification: { since: todayYmd(), by: who } }, "[U visa] Waiting for the certification: no monthly installment is due until it is received.");
  };
  const received = () => {
    if (!/^\d{4}-\d{2}$/.test(month)) { setError("Choose the first month the client pays."); return; }
    const who = getActor().name;
    save(certificationReceivedUpdates(client, month, who), `[U visa] Certification received. The monthly plan starts in ${monthLabel(month)} (due the 15th).`);
  };

  return (
    <>
      {waiting ? (
        <Button size="small" variant="contained" color="success" startIcon={<VerifiedRounded />} onClick={() => { setError(""); setDialog("received"); }}>
          Certification received
        </Button>
      ) : (
        <Button size="small" variant="outlined" startIcon={<HourglassTopRounded />} onClick={() => { setError(""); setDialog("start"); }}>
          Waiting for certification
        </Button>
      )}

      <Dialog open={dialog === "start"} onClose={busy ? undefined : () => setDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Waiting for the U visa certification</DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <Typography variant="body2">
            The initial payment counts as usual. <b>No monthly installment is due</b> until you record the certification:
            {` ${client.firstName || "the client"}`} won't show as past due, on Follow-ups or in aging, and appears on
            Case Setup › Waiting for certification.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialog(null)} disabled={busy}>Cancel</Button>
          <Button variant="contained" onClick={startWaiting} disabled={busy}>{busy ? "Saving…" : "Start waiting"}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={dialog === "received"} onClose={busy ? undefined : () => setDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Certification received</DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <Stack spacing={2}>
            <Typography variant="body2">
              Waiting since {client.waitingCertification?.since || "—"}. Pick the month the monthly plan starts; the first
              installment is due on the 15th of that month.
            </Typography>
            <TextField size="small" label="First installment month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} InputLabelProps={{ shrink: true }} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialog(null)} disabled={busy}>Cancel</Button>
          <Button variant="contained" color="success" onClick={received} disabled={busy}>{busy ? "Saving…" : "Start the plan"}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
