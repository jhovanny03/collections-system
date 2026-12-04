// src/admin/UserManagement.jsx
// Users & roles: invite people, give them a role, turn access off; Roles tab: make roles and
// choose what each one sees (src/admin/RolesPanel.jsx).
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert, Avatar, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  MenuItem, Snackbar, Stack, Tab, Tabs, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from "@mui/material";
import EditRounded from "@mui/icons-material/EditRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import BlockRounded from "@mui/icons-material/BlockRounded";
import CheckCircleOutlineRounded from "@mui/icons-material/CheckCircleOutlineRounded";
import PersonAddAlt1Rounded from "@mui/icons-material/PersonAddAlt1Rounded";
import { useSearchParams } from "react-router-dom";
import { collection, getDocs, doc, updateDoc } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { COMPANY_DOMAIN, isFirmEmail } from "../services/authService";
import db, { app } from "../firebase";
import { useAuth } from "../auth/useAuth";
import { roleOf, BYPASS_EMAIL } from "../auth/permissions";
import RolesPanel, { allRoles } from "./RolesPanel";
import { PageHeader, Section } from "../ui/kit";
import { parseDate } from "../utils/dates";

const ROLE_COLOR = { basic: "default", editor: "primary", lead: "success", admin: "secondary", master: "secondary" };
const ORDER = ["master", "admin", "lead", "editor"];
const nameOf = (u) => [u.firstName, u.lastName].filter(Boolean).join(" ") || u.name || "";

export default function UserManagement() {
  const { user: me, roles, canEdit } = useAuth();
  const manage = canEdit("users");
  const roleList = useMemo(() => allRoles(roles), [roles]);
  const roleById = useMemo(() => Object.fromEntries(roleList.map((r) => [r.id, r])), [roleList]);
  const pickable = roleList.filter((r) => !r.locked);
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "roles" ? "roles" : "people";
  const [rows, setRows] = useState(null);
  const [edit, setEdit] = useState(null);
  const [invite, setInvite] = useState(params.get("invite") ? { emails: "", role: "editor" } : null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(null);
  const [toast, setToast] = useState(null);
  const call = (name, data) => httpsCallable(getFunctions(app), name)(data);

  useEffect(() => {
    getDocs(collection(db, "users"))
      .then((snap) => setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch((e) => {
        console.error(e);
        setRows([]);
        setToast({ type: "error", msg: "Could not load users." });
      });
  }, []);

  const rank = (r) => { const i = ORDER.indexOf(roleOf(r)); return i < 0 ? ORDER.length : i; };
  const sorted = useMemo(() => (rows || []).slice().sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b))), [rows]);
  const isOwner = (r) => String(r.email || "").toLowerCase() === BYPASS_EMAIL;

  const saveEdit = async () => {
    const [firstName, ...rest] = edit.name.trim().split(" ");
    const patch = { name: edit.name.trim(), firstName: firstName || "", lastName: rest.join(" "), role: edit.role, updatedAt: new Date().toISOString() };
    try {
      await updateDoc(doc(db, "users", edit.id), patch);
      setRows((p) => p.map((r) => (r.id === edit.id ? { ...r, ...patch } : r)));
      setEdit(null);
      setToast({ type: "success", msg: "Saved. The change applies the next time they open the app." });
    } catch (e) {
      setToast({ type: "error", msg: e.message || "Could not save." });
    }
  };

  const toggleDisabled = async (r) => {
    const disabled = !r.disabled;
    if (disabled && !window.confirm(`Turn off access for ${nameOf(r) || r.email}? They will be signed out and cannot sign in until you turn it back on.`)) return;
    await updateDoc(doc(db, "users", r.id), { disabled });
    setRows((p) => p.map((x) => (x.id === r.id ? { ...x, disabled } : x)));
    setToast({ type: "success", msg: disabled ? "Access turned off." : "Access turned back on." });
  };

  // One or more people (one email per line, optionally "Name <email>"), all with one role.
  const sendInvite = async () => {
    const lines = invite.emails.split(/[\n,;]+/).map((l) => l.trim()).filter(Boolean);
    const people = lines.map((l) => {
      const m = l.match(/^(.*?)<\s*([^>]+)\s*>$/);
      return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: "", email: l.toLowerCase() };
    });
    if (!people.length) return setToast({ type: "error", msg: "Enter at least one email." });
    const bad = people.find((x) => !/^\S+@\S+\.\S+$/.test(x.email) || !isFirmEmail(x.email));
    if (bad) return setToast({ type: "error", msg: `${bad.email}: only @${COMPANY_DOMAIN} emails can be added.` });
    setBusy(true);
    const added = [];
    const failed = [];
    for (const x of people) {
      try {
        const { data } = await call("inviteUser", { name: x.name, email: x.email, role: invite.role });
        added.push(x.email);
        setRows((p) => [...p, { id: data.uid, name: x.name, email: x.email, role: invite.role, disabled: false, createdAt: new Date() }]);
      } catch (e) {
        failed.push(`${x.email}: ${e.message || "could not add"}`);
      }
    }
    setBusy(false);
    if (added.length) {
      setLink({ emails: added, role: roleById[invite.role]?.name || invite.role, failed });
      setInvite(null);
      if (params.get("invite")) setParams({}, { replace: true });
    } else {
      setToast({ type: "error", msg: failed.join(" · ") });
    }
  };

  const remove = async (r) => {
    if (!window.confirm(`Permanently delete ${nameOf(r) || r.email}'s account? This cannot be undone. (To pause access instead, use "Turn off access".)`)) return;
    try {
      await call("deleteUser", { uid: r.id });
      setRows((p) => p.filter((x) => x.id !== r.id));
      setToast({ type: "success", msg: "Account deleted." });
    } catch (e) {
      setToast({ type: "error", msg: e.message || "Could not delete." });
    }
  };

  const inviteMessage = `You now have access to Rahman Law Collections: ${window.location.origin}\nSign in with your @${COMPANY_DOMAIN} Google account (Sign in with Google). There is no password to set.`;

  return (
    <Box>
      <PageHeader
        title="Users & roles"
        subtitle={`Who can use the app and what each role can see. Only @${COMPANY_DOMAIN} Google accounts can sign in.`}
        actions={
          manage ? (
            <Button variant="contained" startIcon={<PersonAddAlt1Rounded />} onClick={() => setInvite({ emails: "", role: "editor" })}>
              Invite people
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onChange={(_, v) => setParams(v === "roles" ? { tab: "roles" } : {}, { replace: true })} sx={{ mb: 2 }}>
        <Tab value="people" label={`People${rows ? ` (${rows.length})` : ""}`} />
        <Tab value="roles" label={`Roles (${roleList.length})`} />
      </Tabs>
      {tab === "roles" && <RolesPanel people={rows || []} canEdit={manage} />}
      {tab === "people" && (

      <Box>
        <Section pad={false}>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Person</TableCell>
                  <TableCell>Role</TableCell>
                  <TableCell>Access</TableCell>
                  <TableCell>Added</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows === null && (
                  <TableRow><TableCell colSpan={5}>Loading…</TableCell></TableRow>
                )}
                {sorted.map((r) => {
                  const role = roleOf(r);
                  const self = r.id === me?.uid;
                  return (
                    <TableRow key={r.id} hover sx={{ opacity: r.disabled ? 0.55 : 1 }}>
                      <TableCell>
                        <Stack direction="row" spacing={1.25} alignItems="center">
                          <Avatar src={r.profileImageURL} sx={{ width: 32, height: 32, fontSize: 13, bgcolor: "primary.main" }}>{(nameOf(r) || r.email || "?").slice(0, 1).toUpperCase()}</Avatar>
                          <Box>
                            <Typography fontWeight={700} fontSize={14}>{nameOf(r) || "(no name yet)"}{self ? " (you)" : ""}</Typography>
                            <Typography variant="caption" color="text.secondary">{r.email}</Typography>
                          </Box>
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <Tooltip title={roleById[role]?.description || ""}>
                          <Chip size="small" label={roleById[role]?.name || role} color={ROLE_COLOR[role] || "info"} variant={role === "basic" ? "outlined" : "filled"} />
                        </Tooltip>
                      </TableCell>
                      <TableCell>
                        <Chip size="small" variant="outlined" label={r.disabled ? "Turned off" : "Active"} color={r.disabled ? "warning" : "success"} />
                      </TableCell>
                      <TableCell>{parseDate(r.createdAt)?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) || "—"}</TableCell>
                      <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>
                        <Tooltip title="Edit name and role">
                          <span>
                            <IconButton size="small" disabled={!manage || isOwner(r)} onClick={() => setEdit({ id: r.id, name: nameOf(r), role: role === "master" ? "admin" : role })}>
                              <EditRounded fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title={r.disabled ? "Turn access back on" : "Turn off access"}>
                          <span>
                            <IconButton size="small" disabled={!manage || self || isOwner(r)} onClick={() => toggleDisabled(r)}>
                              {r.disabled ? <CheckCircleOutlineRounded fontSize="small" /> : <BlockRounded fontSize="small" />}
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title="Delete account">
                          <span>
                            <IconButton size="small" color="error" disabled={!manage || self || isOwner(r)} onClick={() => remove(r)}>
                              <DeleteOutlineRounded fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        </Section>
      </Box>
      )}

      {/* Edit */}
      <Dialog open={!!edit} onClose={() => setEdit(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Edit person</DialogTitle>
        <DialogContent dividers>
          {edit && (
            <Stack spacing={2}>
              <TextField label="Full name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} fullWidth />
              <TextField select label="Role" value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })} helperText={roleById[edit.role]?.description} fullWidth>
                {pickable.map((r) => <MenuItem key={r.id} value={r.id}>{r.name}</MenuItem>)}
              </TextField>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEdit(null)}>Cancel</Button>
          <Button variant="contained" onClick={saveEdit}>Save</Button>
        </DialogActions>
      </Dialog>

      {/* Invite */}
      <Dialog open={!!invite} onClose={() => !busy && setInvite(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Invite people</DialogTitle>
        <DialogContent dividers>
          {invite && (
            <Stack spacing={2}>
              <TextField label="Work emails" multiline minRows={3} value={invite.emails} onChange={(e) => setInvite({ ...invite, emails: e.target.value })} fullWidth autoFocus
                placeholder={`name@${COMPANY_DOMAIN}\nJane Doe <jane@${COMPANY_DOMAIN}>`} helperText="One per line. Add the name as Jane Doe <email> if you like." />
              <TextField select label="Role" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })} helperText={roleById[invite.role]?.description} fullWidth>
                {pickable.map((r) => <MenuItem key={r.id} value={r.id}>{r.name}</MenuItem>)}
              </TextField>
              <Alert severity="info" variant="outlined">They sign in with their @{COMPANY_DOMAIN} Google account: no password to send. The role applies from their first sign-in.</Alert>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setInvite(null)} disabled={busy}>Cancel</Button>
          <Button variant="contained" onClick={sendInvite} disabled={busy}>{busy ? "Inviting…" : "Invite"}</Button>
        </DialogActions>
      </Dialog>

      {/* Set-password link */}
      <Dialog open={!!link} onClose={() => setLink(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{link?.emails?.length === 1 ? "Invited" : `${link?.emails?.length || 0} people invited`}</DialogTitle>
        <DialogContent dividers>
          <Typography sx={{ mb: 1.5 }}>
            {link?.emails?.join(", ")} can sign in now as <b>{link?.role}</b>. Send them this message (email or Teams):
          </Typography>
          <TextField fullWidth multiline minRows={3} value={inviteMessage} InputProps={{ readOnly: true }} />
          {link?.failed?.length > 0 && <Alert severity="warning" sx={{ mt: 1.5 }}>Not added: {link.failed.join(" · ")}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { navigator.clipboard?.writeText(inviteMessage); setToast({ type: "success", msg: "Message copied." }); }}>Copy message</Button>
          <Button variant="contained" onClick={() => setLink(null)}>Done</Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        {toast ? <Alert severity={toast.type} variant="filled">{toast.msg}</Alert> : <span />}
      </Snackbar>
    </Box>
  );
}
