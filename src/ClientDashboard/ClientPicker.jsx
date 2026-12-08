// src/ClientDashboard/ClientPicker.jsx
// Pick an existing client record: Case Setup's "Add to an existing client" and the client
// page's "Merge a duplicate". Records whose name shares a word with `names` (e.g. the MyCase
// case's client names) are listed first as likely the same person.
import React, { useMemo } from "react";
import { Autocomplete, Box, Chip, Stack, TextField, Typography } from "@mui/material";
import { useClients } from "../data/ClientsProvider";
import { caseIdsOf } from "../billing/mycaseOverlay";

const words = (s) => String(s || "").toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
export const clientLabel = (c) => `${c.firstName || ""} ${c.lastName || ""}`.trim() || "(no name)";

/** Records that look like the same person as `names`, best first. Pure, for tests. */
export function likelySame(clients, names = [], excludeIds = []) {
  const want = new Set(names.flatMap(words));
  if (!want.size) return [];
  return clients
    .filter((c) => !excludeIds.includes(c.id) && String(c.status || "").toLowerCase() !== "closed" && !c.mergedInto)
    .map((c) => ({ c, score: words(`${clientLabel(c)} ${c.caseTitle || ""}`).filter((w) => want.has(w)).length }))
    .filter((x) => x.score >= 2 || (x.score >= 1 && want.size === 1))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}

export default function ClientPicker({ value, onChange, names = [], excludeIds = [], label = "Client", helper }) {
  const { clients, loading } = useClients();
  const options = useMemo(() => {
    const open = clients.filter((c) => !excludeIds.includes(c.id) && String(c.status || "").toLowerCase() !== "closed" && !c.mergedInto);
    const top = likelySame(open, names, excludeIds);
    const topIds = new Set(top.map((c) => c.id));
    return [...top.map((c) => ({ ...c, _likely: true })), ...open.filter((c) => !topIds.has(c.id)).sort((a, b) => clientLabel(a).localeCompare(clientLabel(b)))];
  }, [clients, names, excludeIds]);

  return (
    <Autocomplete
      loading={loading}
      options={options}
      value={value}
      onChange={(_, v) => onChange(v)}
      groupBy={(o) => (o._likely ? "Looks like the same person" : "All clients")}
      getOptionLabel={(o) => clientLabel(o)}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      renderOption={(props, o) => (
        <Box component="li" {...props} key={o.id}>
          <Stack>
            <Typography variant="body2" fontWeight={700}>{clientLabel(o)}</Typography>
            <Typography variant="caption" color="text.secondary">
              {o.caseType || "—"}{o.caseTitle ? ` · ${o.caseTitle.slice(0, 70)}` : ""}
              {caseIdsOf(o).length > 1 ? ` · ${caseIdsOf(o).length} MyCase cases` : ""}
            </Typography>
          </Stack>
          {o.status === "paused" && <Chip size="small" label="Paused" sx={{ ml: 1 }} />}
        </Box>
      )}
      renderInput={(params) => <TextField {...params} size="small" label={label} helperText={helper} placeholder="Type a name" />}
      sx={{ minWidth: 320 }}
    />
  );
}
