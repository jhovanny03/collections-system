// src/Team/TaskProgress.jsx
// Team section: assigned work per person (tasks from src/tasks/), for team leads.
// Assigned, done, open, overdue, done this week; click a person to see their tasks,
// move one to someone else, mark it done or remove it.
import React, { useEffect, useMemo, useState } from "react";
import { Avatar, Box, Chip, Collapse, IconButton, LinearProgress, Stack, Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tabs, Typography } from "@mui/material";
import KeyboardArrowDownRounded from "@mui/icons-material/KeyboardArrowDownRounded";
import KeyboardArrowUpRounded from "@mui/icons-material/KeyboardArrowUpRounded";
import { onSnapshot } from "firebase/firestore";
import { Section, Empty } from "../ui/kit";
import { tasksCol, removeTasks } from "../tasks/taskService";
import { progressByPerson, isOpen } from "../tasks/tasks";
import { useTasks } from "../tasks/TasksProvider";
import { AssignDialog } from "../tasks/Assign";
import { TaskRow } from "../tasks/MyTasks";

const COLS = [
  ["assigned", "Assigned", "Every task given to this person"],
  ["done", "Done", "Closed by hand or on their own when the item left its list"],
  ["open", "Open", "Still to do"],
  ["overdue", "Overdue", "Open and past the due date"],
  ["doneThisWeek", "Done this week", "Since Monday"],
];

function PersonTasks({ p, members, openByKey }) {
  const [tab, setTab] = useState("open");
  const [moving, setMoving] = useState(null);
  const list = p.tasks.filter((t) => (tab === "open" ? isOpen(t) : !isOpen(t)));
  return (
    <Box sx={{ px: 2, py: 1.5, bgcolor: "action.hover" }}>
      <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 1, minHeight: 36, "& .MuiTab-root": { minHeight: 36 } }}>
        <Tab value="open" label={`Open (${p.open})`} />
        <Tab value="done" label={`Done (${p.done})`} />
      </Tabs>
      {list.length === 0 ? <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>Nothing here.</Typography> : list.slice(0, 200).map((t) => (
        <TaskRow key={t.id} t={t} extra={isOpen(t) && (
          <>
            <Chip size="small" clickable label="Move to…" onClick={() => setMoving(t)} />
            <Chip size="small" clickable label="Remove" onClick={() => window.confirm(`Remove the task "${t.title}" from ${p.name}?`) && removeTasks([t]).catch((e) => window.alert(e.message))} />
          </>
        )} />
      ))}
      {list.length > 200 && <Typography variant="caption" color="text.secondary">Showing 200 of {list.length}.</Typography>}
      {moving && (
        <AssignDialog
          items={[{ kind: moving.kind, itemId: moving.itemId, title: moving.title, subtitle: moving.subtitle, link: moving.link }]}
          members={members}
          openByKey={openByKey}
          onClose={() => setMoving(null)}
          onDone={() => setMoving(null)}
        />
      )}
    </Box>
  );
}

export default function TaskProgress() {
  const { members, openByKey } = useTasks();
  const [tasks, setTasks] = useState(null);
  const [openRow, setOpenRow] = useState(null);

  useEffect(() => onSnapshot(
    tasksCol(),
    (s) => setTasks(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (e) => { console.warn("Tasks not loaded:", e.message); setTasks([]); }
  ), []);

  const people = useMemo(() => (tasks ? progressByPerson(tasks) : []), [tasks]);
  const photo = (uid) => members.find((m) => m.uid === uid)?.photo || "";

  return (
    <Section
      title="Assigned work"
      subtitle="Tasks given from Case Setup, MyCase Review and Data quality. A task closes on its own once its item leaves the list. Click a person to see their tasks."
      pad={false}
      sx={{ mb: 3 }}
    >
      {tasks === null && <LinearProgress />}
      {tasks && people.length === 0 && <Empty title="Nothing assigned yet">Tick items on Case Setup, MyCase Review or Data quality and press Assign.</Empty>}
      {people.length > 0 && (
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell padding="checkbox" />
                <TableCell>Person</TableCell>
                {COLS.map(([k, l, h]) => <TableCell key={k} align="right" title={h}>{l}</TableCell>)}
                <TableCell sx={{ width: 160 }}>Progress</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {people.map((p) => {
                const expanded = openRow === p.uid;
                return (
                  <React.Fragment key={p.uid}>
                    <TableRow hover sx={{ cursor: "pointer", "& > td": { borderBottom: expanded ? 0 : undefined } }} onClick={() => setOpenRow(expanded ? null : p.uid)}>
                      <TableCell padding="checkbox">
                        <IconButton size="small" aria-label={expanded ? "Hide tasks" : "Show tasks"}>{expanded ? <KeyboardArrowUpRounded /> : <KeyboardArrowDownRounded />}</IconButton>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={1.25} alignItems="center">
                          <Avatar src={photo(p.uid)} sx={{ width: 30, height: 30, fontSize: 13, bgcolor: "primary.main" }}>{p.name.slice(0, 1)}</Avatar>
                          <Typography fontWeight={700} fontSize={14}>{p.name}</Typography>
                        </Stack>
                      </TableCell>
                      {COLS.map(([k]) => (
                        <TableCell key={k} align="right" sx={{ fontWeight: p[k] ? 800 : 400, color: k === "overdue" && p[k] ? "error.main" : p[k] ? "text.primary" : "text.disabled" }}>{p[k] || "—"}</TableCell>
                      ))}
                      <TableCell>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <LinearProgress variant="determinate" value={(p.done / Math.max(1, p.assigned)) * 100} color={p.overdue ? "warning" : "success"} sx={{ flex: 1, height: 7, borderRadius: 99 }} />
                          <Typography variant="caption" fontWeight={800}>{Math.round((p.done / Math.max(1, p.assigned)) * 100)}%</Typography>
                        </Stack>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell colSpan={COLS.length + 3} sx={{ p: 0 }}>
                        <Collapse in={expanded} unmountOnExit>
                          <PersonTasks p={p} members={members} openByKey={openByKey} />
                        </Collapse>
                      </TableCell>
                    </TableRow>
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Section>
  );
}
