// src/admin/RolesPanel.jsx
// Users & roles → Roles: make roles and choose, section by section, what each one sees
// (No access / View / View & edit). Saved to roles/{id} with the switches the database
// rules and the server read (src/auth/sections.js capsOf). The Owner role is fixed.
import React, { useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, Divider, List, ListItemButton, ListItemText, Stack, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from "@mui/material";
import AddRounded from "@mui/icons-material/AddRounded";
import { deleteDoc, doc, setDoc } from "firebase/firestore";
import db from "../firebase";
import { useAuth } from "../auth/useAuth";
import { getActor } from "../auth/actor";
import { roleOf } from "../auth/permissions";
import {
  SECTIONS, LEVEL_LABELS, BUILT_IN, OWNER_ROLE, resolveRole, roleDoc, roleIdFor, defaultAccess, capsOf,
} from "../auth/sections";
import { Section } from "../ui/kit";

export function allRoles(stored) {
  const ids = [...BUILT_IN, ...Object.keys(stored || {}).filter((id) => !BUILT_IN.includes(id) && id !== OWNER_ROLE)];
  return [resolveRole(OWNER_ROLE), ...ids.map((id) => resolveRole(id, stored[id]))];
}

function capsText(access) {
  const c = capsOf(access);
  const out = [];
  if (c.writes) out.push("changes billing data");
  if (c.assigns) out.push("assigns tasks");
  if (c.manages) out.push("manages people and roles");
  if (c.terminates) out.push("works terminations");
  return out.length ? out.join(" · ") : "read only";
}

export default function RolesPanel({ people, canEdit }) {
  const { roles: stored } = useAuth();
  const list = useMemo(() => allRoles(stored), [stored]);
  const [selId, setSelId] = useState("editor");
  const [draft, setDraft] = useState(null); // { id, name, description, access, isNew }
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const count = (id) => (people || []).filter((p) => roleOf(p) === id).length;

  const sel = draft || list.find((r) => r.id === selId) || list[0];
  const locked = sel.locked || !canEdit;
  const edit = (patch) => setDraft({ ...(draft || { ...sel }), ...patch });
  const setLevel = (key, v) => v && edit({ access: { ...sel.access, [key]: v } });

  const newRole = () => {
    setMsg(null);
    setDraft({ id: null, name: "", description: "", access: defaultAccess("basic"), isNew: true });
  };
  const duplicate = () => setDraft({ id: null, name: `${sel.name} copy`, description: sel.description, access: { ...sel.access }, isNew: true });

  const save = async () => {
    setMsg(null);
    const name = String(draft.name || "").trim();
    if (!name) return setMsg({ type: "error", text: "Give the role a name." });
    if (list.some((r) => r.id !== draft.id && r.name.toLowerCase() === name.toLowerCase())) return setMsg({ type: "error", text: "Another role already has that name." });
    const id = draft.id || roleIdFor(name, list.map((r) => r.id));
    setSaving(true);
    try {
      await setDoc(doc(db, "roles", id), roleDoc(draft, getActor().name));
      setDraft(null);
      setSelId(id);
      setMsg({ type: "success", text: `Saved. People with this role see the change the next time a page loads.` });
    } catch (e) {
      console.error(e);
      setMsg({ type: "error", text: e.message || "Could not save the role." });
    } finally {
      setSaving(false);
    }
  };

  const removeRole = async () => {
    const n = count(sel.id);
    if (sel.builtIn) {
      if (!window.confirm(`Put ${sel.name} back to how it was at the start?`)) return;
    } else {
      if (n) return setMsg({ type: "error", text: `${n} ${n === 1 ? "person has" : "people have"} this role. Give them another role first.` });
      if (!window.confirm(`Delete the ${sel.name} role?`)) return;
    }
    try {
      await deleteDoc(doc(db, "roles", sel.id));
      setDraft(null);
      if (!sel.builtIn) setSelId("editor");
      setMsg({ type: "success", text: sel.builtIn ? "Back to the original access." : "Role deleted." });
    } catch (e) {
      setMsg({ type: "error", text: e.message || "Could not do that." });
    }
  };

  return (
    <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "280px 1fr" }, alignItems: "start" }}>
      <Section title="Roles" pad={false} action={canEdit ? <Button size="small" startIcon={<AddRounded />} onClick={newRole}>New role</Button> : null}>
        <List dense disablePadding>
          {draft?.isNew && (
            <ListItemButton selected><ListItemText primary={draft.name || "New role"} secondary="not saved yet" /></ListItemButton>
          )}
          {list.map((r) => (
            <ListItemButton key={r.id} selected={!draft?.isNew && sel.id === r.id} onClick={() => { setDraft(null); setMsg(null); setSelId(r.id); }}>
              <ListItemText primary={r.name} secondary={`${count(r.id)} ${count(r.id) === 1 ? "person" : "people"}${r.builtIn ? "" : " · custom"}`} />
            </ListItemButton>
          ))}
        </List>
      </Section>

      <Section
        title={sel.isNew ? "New role" : sel.name}
        subtitle={sel.locked ? "The owner account always has everything." : capsText(sel.access)}
        pad={false}
        action={!locked && !sel.isNew ? <Button size="small" onClick={duplicate}>Duplicate</Button> : null}
      >
        {msg && <Alert severity={msg.type} sx={{ mx: 2.25, mb: 1.5 }}>{msg.text}</Alert>}
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ px: 2.25, pb: 2 }}>
          <TextField size="small" label="Role name" value={sel.name} disabled={locked} onChange={(e) => edit({ name: e.target.value })} sx={{ minWidth: 200 }} />
          <TextField size="small" label="What it's for" value={sel.description} disabled={locked} onChange={(e) => edit({ description: e.target.value })} fullWidth />
        </Stack>
        <Table size="small">
          <TableHead><TableRow><TableCell>Section</TableCell><TableCell>Access</TableCell></TableRow></TableHead>
          <TableBody>
            {SECTIONS.map((s) => (
              <TableRow key={s.key} hover>
                <TableCell>
                  <Typography fontWeight={700} fontSize={14}>{s.label}</Typography>
                  {s.help && <Typography variant="caption" color="text.secondary">{s.help}</Typography>}
                </TableCell>
                <TableCell>
                  <ToggleButtonGroup size="small" exclusive value={sel.access[s.key]} disabled={locked} onChange={(_, v) => setLevel(s.key, v)}>
                    <ToggleButton value="none">{LEVEL_LABELS.none}</ToggleButton>
                    <ToggleButton value="view">{LEVEL_LABELS.view}</ToggleButton>
                    {!s.viewOnly && <ToggleButton value="edit">{LEVEL_LABELS.edit}</ToggleButton>}
                  </ToggleButtonGroup>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!locked && (
          <>
            <Divider />
            <Stack direction="row" spacing={1} alignItems="center" sx={{ p: 2 }}>
              <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
                "View & edit" on any billing section (Clients, the Work pages) lets the role change billing data.
                {sel.builtIn && !sel.isNew ? ` ${sel.name} is one of the original roles${sel.edited ? " (changed)" : ""}.` : ""}
              </Typography>
              {!sel.isNew && (sel.edited || !sel.builtIn) && !draft && (
                <Button color="inherit" onClick={removeRole}>{sel.builtIn ? "Reset" : "Delete role"}</Button>
              )}
              {draft && <Button onClick={() => { setDraft(null); setMsg(null); }} disabled={saving}>Cancel</Button>}
              <Button variant="contained" onClick={save} disabled={!draft || saving}>{saving ? "Saving…" : "Save role"}</Button>
            </Stack>
          </>
        )}
        {sel.builtIn && !sel.locked && !sel.isNew && <Box sx={{ px: 2.25, pb: 2 }}><Chip size="small" variant="outlined" label="Original role" /></Box>}
      </Section>
    </Box>
  );
}
