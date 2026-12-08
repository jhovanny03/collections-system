// src/ClientDashboard/MergeClientDialog.jsx
// "Merge a duplicate record": another record of the same person, for another MyCase case
// (e.g. her N400 set up as a new client while she already had an I-751 record), moves into
// this client. Its case, invoice tags and plans come here and its MyCase payments are
// imported here; the duplicate is closed and kept for audit (functions/mycasePaymentsStore.js
// mergeClientInto).
import React, { useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from "@mui/material";
import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../firebase";
import ClientPicker, { clientLabel } from "./ClientPicker";
import { caseIdsOf } from "../billing/mycaseOverlay";
import { sortedPlans } from "../billing/plans";

const money = (n) => `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export default function MergeClientDialog({ open, onClose, client }) {
  const [other, setOther] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);

  const close = () => { if (!saving) { setOther(null); setError(""); setDone(null); onClose(); } };
  const problem = !other ? null
    : caseIdsOf(other).length !== 1 ? "That record has no MyCase case, or follows several: it can't be merged."
    : caseIdsOf(client).includes(caseIdsOf(other)[0]) ? "That record is on the same MyCase case as this client. Use Case Setup → Link problems for duplicates on one case."
    : !Object.keys(other.invoiceRoles || {}).length ? "That record's MyCase invoices are not tagged yet. Set it up on Case Setup first."
    : null;

  const merge = async () => {
    setSaving(true);
    setError("");
    try {
      const { data } = await httpsCallable(getFunctions(app), "mergeClientRecords", { timeout: 300000 })({ targetId: client.id, sourceId: other.id });
      setDone(data);
    } catch (e) {
      setError(e.code === "functions/deadline-exceeded" ? "The server took too long to answer. Reload the page to see whether the merge finished." : e.message || "Could not merge.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} maxWidth="sm" fullWidth>
      <DialogTitle>Merge a duplicate record into {clientLabel(client)}</DialogTitle>
      <DialogContent dividers>
        {done ? (
          <Alert severity="success">
            Merged. {clientLabel(other)}&apos;s case, plans and {done.imported || 0} MyCase payment{done.imported === 1 ? "" : "s"} are on this client now.
            The other record is closed and marked &quot;Merged&quot;.
          </Alert>
        ) : (
          <Stack spacing={2}>
            <Typography variant="body2">
              For the <b>same person</b> with another MyCase case (for example an N400 after an I-751) that was set up as a separate client.
              The other record&apos;s case, invoices and plans move here, its MyCase payments are counted here, and the other record is
              closed (kept for audit). Each case keeps its own plan.
            </Typography>
            <ClientPicker value={other} onChange={setOther} names={[clientLabel(client)]} excludeIds={[client.id]} label="Record to merge in" />
            {other && (
              <Box sx={{ p: 1.5, borderRadius: 2, bgcolor: "action.hover" }}>
                <Typography variant="subtitle2">{clientLabel(other)} · {other.caseType || "—"}</Typography>
                <Typography variant="caption" color="text.secondary" component="div">{other.caseTitle || ""}</Typography>
                <Typography variant="body2" sx={{ mt: 0.5 }}>
                  Initial payment {money(other.initialPaymentAmount)} ·{" "}
                  {sortedPlans(other).map((p) => `plan ${money(p.total)} at ${money(p.monthlyAmount)}/month from ${p.startDate}`).join("; ") || "no monthly plan"}
                </Typography>
              </Box>
            )}
            {problem && <Alert severity="warning">{problem}</Alert>}
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={saving}>{done ? "Close" : "Cancel"}</Button>
        {!done && (
          <Button variant="contained" color="warning" onClick={merge} disabled={!other || !!problem || saving}>
            {saving ? "Merging…" : other ? `Merge ${clientLabel(other)} into this client` : "Merge"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
