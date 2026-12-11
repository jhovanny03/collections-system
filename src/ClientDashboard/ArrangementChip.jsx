// src/ClientDashboard/ArrangementChip.jsx
// "Pays when able" / "Pro bono" chip (src/billing/arrangement.js), with who set it, when and
// why in the tooltip. Takes the client doc (client page) or a book row (client list: row.
// arrangement + row.arrangementInfo, src/billing/book.js).
import React from "react";
import { Chip, Tooltip } from "@mui/material";
import { arrangementOf, arrangementLabel, PRO_BONO } from "../billing/arrangement";
import { parseDate, todayYMD } from "../utils/dates";

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** The balance wording: "Balance left $X · pays when able" or "Pro bono (written off $X)". */
export function arrangementBalanceText(arrangement, balance, writtenOff) {
  if (arrangement === PRO_BONO) return `Pro bono (written off ${money(writtenOff)})`;
  if (arrangement) return `Balance left ${money(balance)} · pays when able`;
  return "";
}

/** { arrangement, since, by, note } from a client doc or a book row; arrangement null when none. */
export function arrangementInfo({ client, row }) {
  if (row) return { arrangement: row.arrangement || null, ...(row.arrangementInfo || {}) };
  if (!client || String(client.status || "").toLowerCase() === "closed") return { arrangement: null };
  const since = parseDate(client.arrangementSince);
  return { arrangement: arrangementOf(client), since: since ? todayYMD(since) : null, by: client.arrangementBy || "", note: client.arrangementNote || "" };
}

/** "Since 2026-03-01 · By Ana · Note: attorney approved low bono" */
export function arrangementDetails(info) {
  return [info.since && `Since ${info.since}`, info.by && `By ${info.by}`, info.note && `Note: ${info.note}`].filter(Boolean).join(" · ");
}

export default function ArrangementChip({ client, row, size = "small", sx }) {
  const info = arrangementInfo({ client, row });
  const a = info.arrangement;
  if (!a) return null;
  const what = a === PRO_BONO ? "Pro bono: owes nothing, the rest is written off." : "Pay when able: no installment falls due; payments lower the balance.";
  const details = arrangementDetails(info);
  return (
    <Tooltip title={details ? `${what} ${details}` : what}>
      <Chip size={size} label={arrangementLabel(a)} color={a === PRO_BONO ? "secondary" : "info"} variant={a === PRO_BONO ? "filled" : "outlined"} sx={sx} />
    </Tooltip>
  );
}
