// src/ClientDashboard/ClientActions.js: Pause / Skip months / Close (skips: SkipMonthsDialog.jsx)
import React, { useState } from "react";
import { doc, updateDoc, serverTimestamp } from "firebase/firestore";
import db from "../firebase";
import { getActor } from "../auth/actor";
import {
  Stack,
  Button,
  Tooltip,
  Paper,
} from "@mui/material";
import PauseIcon from "@mui/icons-material/PauseCircle";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import CloseIcon from "@mui/icons-material/HighlightOff";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import CalendarMonthIcon from "@mui/icons-material/CalendarMonth";
import SkipMonthsDialog from "./SkipMonthsDialog";

// ---------- Main Actions ----------
/** Pause / Skip / Close. `compact` renders small buttons for the profile header. */
export default function ClientActions({ client, setClient, compact = false }) {
  const [skipOpen, setSkipOpen] = useState(false);

  // Pause: freeze projection, don’t modify history
  const pause = async () => {
    if (!client?.id) return;
    const ref = doc(db, "clients", client.id);
    await updateDoc(ref, {
      status: "paused",
      pauseStartedAt: serverTimestamp(),
    });
    setClient((c) => ({
      ...c,
      status: "paused",
      pauseStartedAt: new Date(),
    }));
  };

  // Resume: only unpause
  const resume = async () => {
    if (!client?.id) return;
    const ref = doc(db, "clients", client.id);
    await updateDoc(ref, {
      status: "active",
      pauseStartedAt: null,
    });
    setClient((c) => ({
      ...c,
      status: "active",
      pauseStartedAt: null,
    }));
  };

  // Close: mark as closed, clear expected projections
  const closeCase = async () => {
    if (!client?.id) return;
    if (!window.confirm("Close this case? No more payments will be required.")) return;
    const ref = doc(db, "clients", client.id);
    // Closed by a person: the MyCase sync never reopens it on its own.
    await updateDoc(ref, {
      status: "closed",
      closedAt: serverTimestamp(),
      closedBy: getActor().name,
      closedReason: "Closed in Collections",
    });
    setClient((c) => ({
      ...c,
      status: "closed",
      closedAt: new Date(),
    }));
  };

  // ✅ Reopen: restore to active, keep historical months intact
  const reopenCase = async () => {
    if (!client?.id) return;
    const ref = doc(db, "clients", client.id);
    await updateDoc(ref, {
      status: "active",
      closedAt: null,
      closedBy: null,
      closedReason: null,
    });
    setClient((c) => ({
      ...c,
      status: "active",
      closedAt: null,
    }));
  };

  const isClosed = client?.status === "closed";
  const isPaused = client?.status === "paused";

  if (!client?.id) return null;

  const skipDialog = (
    <SkipMonthsDialog
      open={skipOpen}
      onClose={() => setSkipOpen(false)}
      client={client}
      onSaved={(saved) => setClient((c) => ({ ...c, ...saved }))}
    />
  );

  if (compact) {
    return (
      <>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {isClosed ? (
            <Button size="small" variant="contained" color="success" startIcon={<RestartAltIcon />} onClick={reopenCase}>Reopen</Button>
          ) : isPaused ? (
            <Tooltip title="Resume expected payments (past-due months stay the same)">
              <Button size="small" variant="contained" color="success" startIcon={<PlayArrowIcon />} onClick={resume}>Resume</Button>
            </Tooltip>
          ) : (
            <Tooltip title="Pause expected payments (no new due months while paused)">
              <Button size="small" variant="outlined" color="warning" startIcon={<PauseIcon />} onClick={pause}>Pause</Button>
            </Tooltip>
          )}
          <Tooltip title="Move months to the end of the plan (not due now; the plan runs longer)">
            <span>
              <Button size="small" variant="outlined" startIcon={<CalendarMonthIcon />} onClick={() => setSkipOpen(true)} disabled={isClosed}>Skip months</Button>
            </span>
          </Tooltip>
          {!isClosed && (
            <Tooltip title="Close this client (no more payments required)">
              <Button size="small" variant="outlined" color="error" startIcon={<CloseIcon />} onClick={closeCase}>Close</Button>
            </Tooltip>
          )}
        </Stack>
        {skipDialog}
      </>
    );
  }

  return (
    <>
      <Paper
        elevation={1}
        sx={{
          p: 2,
          mb: 2,
          display: "inline-flex",
          gap: 2,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        {isClosed ? (
          <Tooltip title="Reopen this case and restore previous payment schedule">
            <Button
              variant="contained"
              color="success"
              startIcon={<RestartAltIcon />}
              onClick={reopenCase}
              size="large"
            >
              Reopen Case
            </Button>
          </Tooltip>
        ) : isPaused ? (
          <Tooltip title="Resume expected payments (past-due months stay the same)">
            <Button
              variant="contained"
              color="success"
              startIcon={<PlayArrowIcon />}
              onClick={resume}
              size="large"
            >
              Resume Payments
            </Button>
          </Tooltip>
        ) : (
          <Tooltip title="Pause expected payments (no new due months while paused)">
            <Button
              variant="contained"
              color="warning"
              startIcon={<PauseIcon />}
              onClick={pause}
              size="large"
            >
              Pause Payments
            </Button>
          </Tooltip>
        )}

        <Tooltip title="Move months to the end of the plan (not due now; the plan runs longer)">
          <span>
            <Button
              variant="outlined"
              color="warning"
              startIcon={<CalendarMonthIcon />}
              onClick={() => setSkipOpen(true)}
              size="large"
              disabled={isClosed}
            >
              Skip months
            </Button>
          </span>
        </Tooltip>

        <Tooltip title="Permanently close this case (no more payments required)">
          <Button
            variant="outlined"
            color="error"
            startIcon={<CloseIcon />}
            onClick={closeCase}
            disabled={isClosed}
            size="large"
          >
            Close Case
          </Button>
        </Tooltip>
      </Paper>

      {skipDialog}
    </>
  );
}