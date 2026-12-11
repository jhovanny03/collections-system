// src/ClientDashboard/ArrangementDialog.jsx
// Payment arrangement for low bono / pro bono clients (src/billing/arrangement.js):
// Normal plan / Pay when able / Pro bono, with a required note. Going back to a normal plan
// skips the months that fell while on the arrangement, like resuming a pause.
import React, { useEffect, useState } from "react";
import { doc, updateDoc, arrayUnion, serverTimestamp } from "firebase/firestore";
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, RadioGroup, FormControlLabel, Radio,
  TextField, Typography, Alert, Stack,
} from "@mui/material";
import db from "../firebase";
import { getActor } from "../auth/actor";
import { ARRANGEMENTS, arrangementOf, arrangementUpdate, arrangementLabel } from "../billing/arrangement";
import { arrangementEndChange } from "../billing/skips";

const keyOf = (a) => a || "normal";
const fromKey = (k) => (k === "normal" ? null : k);

export default function ArrangementDialog({ open, onClose, client, setClient }) {
  const current = arrangementOf(client);
  const [choice, setChoice] = useState(keyOf(current));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setChoice(keyOf(current));
      setNote("");
      setError("");
    }
  }, [open, current]);

  const next = fromKey(choice);
  const changed = next !== current;
  // Back to a normal plan: the months that fell while on the arrangement are skipped.
  const preview = changed && !next && current && client ? arrangementEndChange(client, new Date(), { name: "", uid: "" }, "") : null;

  const save = async () => {
    if (!client?.id || !changed || !note.trim()) return;
    setSaving(true);
    setError("");
    try {
      const actor = getActor();
      const at = new Date().toISOString();
      const { fields, entry } = arrangementUpdate(client, next, { note, by: actor.name, at });
      const change = !next && current ? arrangementEndChange(client, new Date(), { name: actor.name, uid: actor.uid }, at) : null;
      const skips = change && change.added.length ? { skipMonths: change.skipMonths, skipNotes: change.skipNotes } : {};
      await updateDoc(doc(db, "clients", client.id), {
        ...fields,
        arrangementHistory: arrayUnion(entry),
        ...skips,
        ...(change && change.added.length ? { skipUpdatedAt: serverTimestamp(), skipHistory: arrayUnion(...change.history) } : {}),
      });
      setClient((c) => ({
        ...c,
        ...fields,
        arrangementHistory: [...(c.arrangementHistory || []), entry],
        ...skips,
        ...(change && change.added.length ? { skipHistory: [...(c.skipHistory || []), ...change.history] } : {}),
      }));
      onClose();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Payment arrangement</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          <Typography variant="body2" color="text.secondary">
            For low bono / pro bono clients who cannot be on a payment plan. Now: <b>{current ? arrangementLabel(current) : "Normal plan"}</b>
            {current && client.arrangementSince ? ` since ${String(client.arrangementSince).slice(0, 10)}` : ""}.
          </Typography>
          <RadioGroup value={choice} onChange={(e) => setChoice(e.target.value)}>
            {ARRANGEMENTS.map((a) => (
              <FormControlLabel
                key={keyOf(a.key)}
                value={keyOf(a.key)}
                control={<Radio size="small" />}
                label={
                  <span>
                    <Typography variant="body2" component="span" fontWeight={600}>{a.label}</Typography>
                    <Typography variant="caption" component="div" color="text.secondary">{a.help}</Typography>
                  </span>
                }
                sx={{ alignItems: "flex-start", mb: 1, "& .MuiRadio-root": { pt: 0.25 } }}
              />
            ))}
          </RadioGroup>
          {preview && (
            <Alert severity="info">
              {preview.added.length
                ? `The plan resumes this month. ${preview.added.length} month${preview.added.length === 1 ? "" : "s"} that fell on the arrangement (${preview.added.join(", ")}) move to the end of the plan, not owed now.`
                : "The plan resumes this month; no months fell due while on the arrangement."}
            </Alert>
          )}
          <TextField
            label="Note (required)"
            placeholder="e.g. attorney approved low bono"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            required
            fullWidth
            multiline
            minRows={2}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !changed || !note.trim()}>{saving ? "Saving…" : "Save"}</Button>
      </DialogActions>
    </Dialog>
  );
}
