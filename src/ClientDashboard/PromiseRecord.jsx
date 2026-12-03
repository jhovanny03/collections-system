// src/ClientDashboard/PromiseRecord.jsx
// How a client keeps their payment promises (src/billing/promises.js): a one-word read
// ("Keeps promises", "Keeps moving dates"...), the counts, and every promise as a dot.
//  - PromiseRecordView: the summary, for any page that already has the record
//  - default (PromiseRecordCard): the client page card; loads the client's saved promises
import React, { useEffect, useMemo, useState } from "react";
import { Box, Card, CardContent, CardHeader, Chip, Stack, Tooltip, Typography } from "@mui/material";
import HandshakeRounded from "@mui/icons-material/HandshakeRounded";
import { collection, getDocs, query, where } from "firebase/firestore";
import db from "../firebase";
import { promiseRecord } from "../billing/promises";
import { withMyCasePayments } from "../billing/mycaseOverlay";

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const shortDate = (ymd) => (ymd ? new Date(`${String(ymd).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "");
export const STATUS_LOOK = {
  kept: { label: "Kept", color: "success.main" },
  moved: { label: "Moved", color: "warning.main" },
  broken: { label: "Broken", color: "error.main" },
  open: { label: "Open", color: "text.disabled" },
};

/** Summary line + dots. rec: the result of promiseRecord(). */
export function PromiseRecordView({ rec, max = 24 }) {
  if (!rec || !rec.summary.made) return <Typography variant="body2" color="text.secondary">No promises on record.</Typography>;
  const s = rec.summary;
  const parts = [`${s.made} promise${s.made === 1 ? "" : "s"}`, `${s.kept} kept`, `${s.broken} broken`];
  if (s.moved) parts.push(`date moved ${s.moved} time${s.moved === 1 ? "" : "s"}`);
  if (s.open) parts.push(`${s.open} open`);
  return (
    <Box>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
        <Chip size="small" label={rec.label} color={rec.tone} variant={rec.tone === "default" ? "outlined" : "filled"} sx={{ fontWeight: 800 }} />
        <Typography variant="body2" color="text.secondary">{parts.join(" · ")}</Typography>
      </Stack>
      <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
        {rec.list.slice(-max).map((p, i) => {
          const look = STATUS_LOOK[p.status];
          const tip = `Made ${shortDate(p.createdAt) || "—"}${p.createdBy ? ` by ${p.createdBy}` : ""}: ${money(p.amount)} on ${shortDate(p.date)} · ${look.label}`
            + (p.status === "moved" && p.movedTo ? ` (changed to ${shortDate(p.movedTo)})` : "")
            + (p.paid ? ` · paid ${money(p.paid)}` : "");
          return (
            <Tooltip key={i} title={tip}>
              <Box sx={{ width: 14, height: 14, borderRadius: "50%", bgcolor: look.color, opacity: p.status === "open" ? 0.5 : 1 }} />
            </Tooltip>
          );
        })}
      </Stack>
    </Box>
  );
}

/** Client page: the client's whole promise record. */
export default function PromiseRecordCard({ client }) {
  const [docs, setDocs] = useState(null);
  useEffect(() => {
    if (!client?.id) return undefined;
    let live = true;
    getDocs(query(collection(db, "paymentPromises"), where("clientId", "==", client.id)))
      .then((s) => live && setDocs(s.docs.map((d) => d.data())))
      .catch(() => live && setDocs([]));
    return () => { live = false; };
  }, [client?.id]);
  const rec = useMemo(() => {
    if (!docs) return null;
    const payments = (withMyCasePayments(client) || client).payments || [];
    return promiseRecord(client, docs, payments, new Date());
  }, [client, docs]);
  if (!rec || !rec.summary.made) return null;
  return (
    <Card sx={{ borderRadius: 3, mb: 3 }}>
      <CardHeader avatar={<HandshakeRounded color="primary" />} title="Promise record" subheader="Every payment promise this client made and what became of it (3 days' grace after each date)."
        sx={{ "& .MuiCardHeader-title": { fontWeight: 700 } }} />
      <CardContent sx={{ pt: 0 }}>
        <PromiseRecordView rec={rec} />
        <Stack spacing={0.5} sx={{ mt: 2 }}>
          {rec.list.slice().reverse().slice(0, 12).map((p, i) => (
            <Stack key={i} direction="row" spacing={1.5} alignItems="center">
              <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: STATUS_LOOK[p.status].color, flex: "none" }} />
              <Typography variant="body2" sx={{ minWidth: 110 }}>{money(p.amount)} on {shortDate(p.date)}</Typography>
              <Typography variant="body2" fontWeight={700} sx={{ minWidth: 60 }}>{STATUS_LOOK[p.status].label}</Typography>
              <Typography variant="caption" color="text.secondary" noWrap>
                {p.status === "moved" && p.movedTo ? `changed to ${shortDate(p.movedTo)} · ` : ""}made {shortDate(p.createdAt) || "—"}{p.createdBy ? ` by ${p.createdBy}` : ""}
              </Typography>
            </Stack>
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
}
