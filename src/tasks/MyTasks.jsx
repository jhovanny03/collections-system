// src/tasks/MyTasks.jsx
// "My tasks": what a team lead assigned to me, each linking straight to the item.
// A task closes on its own once the item leaves its queue (TasksProvider), or by hand here.
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Box, Button, Card, Chip, LinearProgress, Stack, Tab, Tabs, Typography } from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { Link as RouterLink } from "react-router-dom";
import { onSnapshot, query, where } from "firebase/firestore";
import { useAuth } from "../auth/useAuth";
import { PageHeader, Empty } from "../ui/kit";
import { useTasks } from "./TasksProvider";
import { tasksCol, markDone, reopen } from "./taskService";
import { KINDS, QUEUES, dueLabel, isOverdue, sortTasks, weekStart } from "./tasks";

/** One task as a card: what, where it opens, due date, note and done / reopen. */
export function TaskRow({ t, actions = true, extra }) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const late = isOverdue(t);
  const open = t.status !== "done";
  const bar = !open ? theme.palette.success.main : late ? theme.palette.error.main : theme.palette.secondary.main;
  const act = async (fn) => {
    setBusy(true);
    try {
      await fn(t);
    } catch (e) {
      window.alert(`Could not save: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card sx={{ display: "grid", gridTemplateColumns: "4px minmax(0, 1fr) auto", gap: 2, mb: 1, pr: 2, py: 1.5, alignItems: "center", opacity: open ? 1 : 0.75,
      "&::before": { content: '""', alignSelf: "stretch", borderRadius: "0 4px 4px 0", bgcolor: bar } }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography fontWeight={800} noWrap>{t.title}</Typography>
        <Typography variant="caption" color="text.secondary" component="div" noWrap>
          {[KINDS[t.kind]?.label, QUEUES[t.queue]?.label, t.subtitle].filter(Boolean).join(" · ")}
        </Typography>
        <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap" sx={{ mt: 0.75 }}>
          {t.dueDate && <Chip size="small" label={dueLabel(t)} color={late ? "error" : "default"} variant={late ? "filled" : "outlined"} sx={{ fontWeight: 800 }} />}
          <Chip size="small" variant="outlined" label={`Assigned by ${t.assignedByName || "?"} · ${String(t.assignedAt || "").slice(0, 10)}`} />
          {!open && <Chip size="small" color="success" variant="outlined" label={`${t.doneHow === "auto" ? "Done on its own" : `Done by ${t.doneBy || "?"}`} · ${String(t.doneAt || "").slice(0, 10)}${t.doneReason ? ` · ${t.doneReason}` : ""}`} />}
          {extra}
        </Stack>
        {t.note && (
          <Typography variant="body2" sx={{ mt: 0.75, px: 1, py: 0.5, borderRadius: 1.5, bgcolor: alpha(theme.palette.info.main, 0.08) }}>
            {t.note}
          </Typography>
        )}
      </Box>
      <Stack direction="row" spacing={1} alignItems="center">
        {open && t.link && <Button size="small" variant="contained" component={RouterLink} to={t.link}>Open</Button>}
        {actions && (open
          ? <Button size="small" variant="outlined" disabled={busy} onClick={() => act((x) => markDone(x, "manual"))}>Mark done</Button>
          : <Button size="small" color="inherit" disabled={busy} onClick={() => act(reopen)}>Reopen</Button>)}
      </Stack>
    </Card>
  );
}

export default function MyTasks() {
  const { user } = useAuth();
  const { mine, ready } = useTasks();
  const [tab, setTab] = useState("open");
  const [done, setDone] = useState(null);

  // Done ones: loaded when that tab is opened (only the last 30 days are shown).
  useEffect(() => {
    if (tab !== "done" || !user) return undefined;
    return onSnapshot(
      query(tasksCol(), where("assigneeUid", "==", user.uid), where("status", "==", "done")),
      (s) => setDone(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => setDone([])
    );
  }, [tab, user]);

  const open = useMemo(() => sortTasks(mine), [mine]);
  const overdue = open.filter((t) => isOverdue(t)).length;
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const recent = useMemo(() => sortTasks((done || []).filter((t) => String(t.doneAt || "") >= since)), [done, since]);
  const thisWeek = (done || []).filter((t) => String(t.doneAt || "") >= weekStart().toISOString()).length;
  const byQueue = useMemo(() => {
    const m = {};
    open.forEach((t) => { (m[t.queue] = m[t.queue] || []).push(t); });
    return m;
  }, [open]);

  return (
    <Box>
      <PageHeader
        title="My tasks"
        subtitle="What your team lead assigned to you. A task closes on its own once the item leaves its list (the case is set up, the review resolved, the data-quality issue cleared), or mark it done yourself."
      />
      {!ready && <LinearProgress sx={{ mb: 2 }} />}
      <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
        <Tab value="open" label={`To do (${open.length})`} />
        <Tab value="done" label={`Done · last 30 days${done ? ` (${recent.length})` : ""}`} />
      </Tabs>

      {tab === "open" && (
        <>
          {overdue > 0 && <Alert severity="error" sx={{ mb: 2 }}>{overdue} task{overdue === 1 ? " is" : "s are"} past due.</Alert>}
          {ready && open.length === 0 && <Card><Empty title="Nothing assigned to you">When your team lead assigns you work, it shows here.</Empty></Card>}
          {Object.entries(QUEUES).filter(([q]) => byQueue[q]).map(([q, meta]) => (
            <Box key={q} sx={{ mb: 2.5 }}>
              <Typography variant="overline" color="text.secondary" fontWeight={800}>{meta.label} · {byQueue[q].length}</Typography>
              {byQueue[q].map((t) => <TaskRow key={t.id} t={t} />)}
            </Box>
          ))}
        </>
      )}

      {tab === "done" && (
        <>
          {done === null && <LinearProgress />}
          {done && (
            <Typography variant="body2" color="text.secondary" fontWeight={700} sx={{ mb: 1.5 }}>
              {thisWeek} done this week.
            </Typography>
          )}
          {done && recent.length === 0 && <Card><Empty title="Nothing done in the last 30 days" /></Card>}
          {recent.map((t) => <TaskRow key={t.id} t={t} />)}
        </>
      )}
    </Box>
  );
}
