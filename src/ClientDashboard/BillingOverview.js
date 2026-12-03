// src/ClientDashboard/BillingOverview.js
import React from "react";
import {
  Card,
  CardContent,
  Grid,
  Typography,
  Box,
  LinearProgress,
  Chip,
  Divider,
  Stack,
} from "@mui/material";
import { motion } from "framer-motion";
import PersonIcon from "@mui/icons-material/Person";
import BalanceIcon from "@mui/icons-material/Gavel";
import StatusIcon from "@mui/icons-material/Info";
import AttachMoneyIcon from "@mui/icons-material/AttachMoney";
import PaidIcon from "@mui/icons-material/Paid";
import CalendarMonthIcon from "@mui/icons-material/CalendarMonth";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import { asDate, formatDate, LONG_DATE } from "../utils/dates";
import { installmentPayments, clientPosition, planLedger } from "../billing/ledger";
import { planViews } from "../billing/plans";

export default function BillingOverview({ client }) {
  const status = client?.status || "active"; // "active" | "paused" | "closed"
  const isPaused = status === "paused";
  const isClosed = status === "closed";

  // ---------- helpers ----------
  const toDate = (raw) =>
    raw?.seconds ? asDate(raw.seconds * 1000) : asDate(raw);
  const money = (n) =>
    `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0 })}`;
  const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);
  const ymKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  const labelFor = (d) =>
    `${d.toLocaleString("default", { month: "long" })} ${d.getFullYear()}`;

  // ---------- base data ----------
  const invoiceBase = Number(client?.invoiceTotal || 0);
  const adjustments = Array.isArray(client?.invoiceAdjustments)
    ? client.invoiceAdjustments
    : [];
  const adjToBalanceTotal = adjustments.reduce((sum, a) => {
    const applyTo = (a?.applyTo || "balance").toLowerCase();
    const amt = Number(a?.amount || 0);
    const dp = Number(a?.downPayment || 0);
    return applyTo === "balance" ? sum + (amt - dp) : sum;
  }, 0);
  const invoiceEffective = Math.max(0, invoiceBase + adjToBalanceTotal);

  const initialPayment = parseFloat(client?.initialPaymentAmount || 0);
  const allPayments = client?.payments || [];
  // Waiting for the U visa certification: the plan has not started (src/billing/ledger.js).
  const waitingCert = !!(client.waitingCertification && client.waitingCertification.since);
  const rawStart = waitingCert ? null : client.firstInstallmentDate;

  // ✅ Collectible cap = what’s left to collect after the initial payment
  const collectibleCap = Math.max(0, invoiceEffective - initialPayment);

  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    if (waitingCert) setError("Waiting for the U visa certification: the monthly plan starts once it is received.");
    else if (!rawStart) setError("Missing first installment date.");
    else setError(null);
  }, [rawStart, waitingCert]);

  // ---------- schedule + logic ----------
  const expectedAnchor = client.expectedAnchor
    ? asDate(client.expectedAnchor)
    : null;
  const anchorDate = expectedAnchor || toDate(rawStart || new Date());
  const firstDueDate = new Date(
    anchorDate.getFullYear(),
    anchorDate.getMonth(),
    15
  );

  const today = new Date();
  const pauseStartedAt = client.pauseStartedAt
    ? toDate(client.pauseStartedAt)
    : null;

  const skipSet = new Set((client.skipMonths || []).map(String));
  const monthIsSkipped = (d) => skipSet.has(ymKey(d));

  const schedule = (client.installmentSchedule || [])
    .slice()
    .sort((a, b) => asDate(a.start) - asDate(b.start));

  const getInstallmentAmountForDate = (date) => {
    for (const s of schedule) {
      const sStart = asDate(s.start);
      const sEnd = asDate(s.end);
      if (date >= sStart && date <= sEnd) return Number(s.amount);
    }
    return 500; // default
  };

  // ✅ EXCLUDE the initial (down) payment from installments: ONLY strictly after initialPaymentDate
  // Same rule as everywhere else (src/billing/ledger.js): the initial payment only takes
  // what it is owed; anything else paid that day counts toward installments.
  const paymentsAfterInitial = allPayments.length ? installmentPayments(client) : [];
  const paymentPool = paymentsAfterInitial.map((p) => ({
    amount: Number(p.amount),
    date: p.date,
  }));

  // ---------- build months up to cutoff (cap by invoice total) ----------
  const monthsUpToCutoff = [];
  if (!isClosed) {
    const cutoff =
      isPaused && pauseStartedAt
        ? new Date(
            pauseStartedAt.getFullYear(),
            pauseStartedAt.getMonth(),
            pauseStartedAt.getDate() >= 15 ? 15 : 14
          )
        : today;

    const cursor = asDate(firstDueDate);
    let expectedAccum = 0; // running total of expected installments
    while (cursor <= cutoff) {
      if (!monthIsSkipped(cursor)) {
        const amt = getInstallmentAmountForDate(cursor);
        if (expectedAccum >= collectibleCap) break;
        if (expectedAccum + amt > collectibleCap) break;

        monthsUpToCutoff.push(asDate(cursor));
        expectedAccum += amt;
      }
      cursor.setMonth(cursor.getMonth() + 1);
    }
  }

  // ---------- allocate payments FIFO ----------
  let validTotalPaid = 0;
  const dueMonths = [];
  for (const monthDate of monthsUpToCutoff) {
    const amountDue = getInstallmentAmountForDate(monthDate);
    let monthPaid = 0;
    for (const p of paymentPool) {
      if (p.amount <= 0) continue;
      if (monthPaid >= amountDue) break;
      const used = Math.min(amountDue - monthPaid, p.amount);
      monthPaid += used;
      validTotalPaid += used;
      p.amount -= used;
    }
    if (monthPaid < amountDue) {
      dueMonths.push({ label: labelFor(monthDate), amount: amountDue });
    }
  }

  // ---------- handle future prepayments ----------
  if (!isClosed && !isPaused) {
    let leftover = paymentPool.reduce((s, p) => s + (p.amount || 0), 0);
    if (leftover > 0) {
      const futureCursor = asDate(today);
      futureCursor.setDate(15);
      if (futureCursor <= today) futureCursor.setMonth(futureCursor.getMonth() + 1);
      let guard = 0;
      while (leftover > 0 && guard < 60) {
        if (monthIsSkipped(futureCursor)) {
          futureCursor.setMonth(futureCursor.getMonth() + 1);
          guard++;
          continue;
        }
        const amt = getInstallmentAmountForDate(futureCursor);
        const use = Math.min(amt, leftover);
        validTotalPaid += use;
        leftover -= use;
        futureCursor.setMonth(futureCursor.getMonth() + 1);
        guard++;
      }
    }
  }

  // Owed and balance come from the installment ledger, so this card matches the header.
  const position = clientPosition(client, today);
  dueMonths.splice(
    0,
    dueMonths.length,
    ...planViews(client)
      .flatMap((v) => planLedger(v, today).months)
      .filter((m) => m.paid < m.amount - 0.005)
      .sort((a, b) => a.due - b.due)
      .map((m) => ({ label: labelFor(m.due), amount: m.amount - m.paid }))
  );
  const amountDue = isClosed ? 0 : position.owedNow;
  const remainingBalance = isClosed ? 0 : position.balance;

  // ✅ If fully paid, clear due months
  if (remainingBalance <= 0) {
    dueMonths.length = 0;
  }

  // ---------- simulate unpaid to find next month ----------
  const simPool = paymentsAfterInitial.map((p) => ({
    amount: Number(p.amount),
    date: p.date,
  }));
  const monthIsFullyPaid = (d, pool) => {
    if (monthIsSkipped(d)) return true;
    const due = getInstallmentAmountForDate(d);
    let paid = 0;
    for (const p of pool) {
      if (p.amount <= 0) continue;
      const take = Math.min(due - paid, p.amount);
      paid += take;
      p.amount -= take;
      if (paid >= due) break;
    }
    return paid >= due;
  };
  const firstUnpaid = asDate(firstDueDate);
  let guardSim = 0;
  while (
    !isClosed &&
    !isPaused &&
    guardSim < 120 &&
    monthIsFullyPaid(firstUnpaid, simPool)
  ) {
    firstUnpaid.setMonth(firstUnpaid.getMonth() + 1);
    guardSim++;
  }

  // ---------- project future months ----------
  const futureMonths = [];
  if (!isClosed && !isPaused && remainingBalance > 0) {
    let futureStartDate = asDate(firstUnpaid);
    const cutoff = asDate(futureStartDate);
    cutoff.setFullYear(cutoff.getFullYear() + 3);
    let futureAccum = 0;
    let guard = 0;
    while (
      futureStartDate <= cutoff &&
      futureAccum < remainingBalance &&
      futureMonths.length < 48 &&
      guard < 60
    ) {
      if (monthIsSkipped(futureStartDate)) {
        futureStartDate.setMonth(futureStartDate.getMonth() + 1);
        guard++;
        continue;
      }
      const amt = getInstallmentAmountForDate(futureStartDate);
      futureMonths.push({ label: labelFor(futureStartDate), amount: amt });
      futureAccum += amt;
      futureStartDate.setMonth(futureStartDate.getMonth() + 1);
      guard++;
    }
  }

  const expectedSegments = React.useMemo(() => {
    if (!futureMonths.length) return [];
    const segs = [];
    let startIdx = 0;
    for (let i = 1; i <= futureMonths.length; i++) {
      const prev = futureMonths[i - 1];
      const curr = futureMonths[i];
      const breakHere = !curr || curr.amount !== prev.amount;
      if (breakHere) {
        const slice = futureMonths.slice(startIdx, i);
        const from = slice[0].label;
        const to = slice[slice.length - 1].label;
        const amount = slice[0].amount;
        segs.push({
          from,
          to,
          amount,
          count: slice.length,
          monthsList: slice.map((m) => m.label),
        });
        startIdx = i;
      }
    }
    return segs;
    // futureMonths is rebuilt every render from the client; recompute when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, futureMonths.length]);

  if (error) return <Typography color="error">{error}</Typography>;

  // ---------- UI ----------
  const getLastPaymentDisplay = () => {
    // ✅ show last INSTALLMENT payment (exclude initial)
    const installmentPays = paymentsAfterInitial;
    if (!installmentPays.length) {
      if (client.initialPaymentDate && client.initialPaymentAmount) {
        const d = formatDate(client.initialPaymentDate, LONG_DATE);
        return `No installments recorded — Initial on ${d} – $${Number(
          client.initialPaymentAmount
        ).toLocaleString()}`;
      }
      return "No installments recorded";
    }
    const latest = installmentPays.reduce((latest, p) =>
      asDate(p.date) > asDate(latest.date) ? p : latest
    );
    const dateStr = formatDate(latest.date, LONG_DATE);
    return `${dateStr} – $${Number(latest.amount).toLocaleString()}`;
  };

  const rows = [
    { label: "Name", value: `${client.firstName} ${client.lastName}`, icon: <PersonIcon /> },
    { label: "Case Type", value: client.caseType, icon: <BalanceIcon /> },
    { label: "Case Status", value: client.caseStatus, icon: <StatusIcon /> },
    { label: "Invoice Total (Base)", value: money(invoiceBase), icon: <AttachMoneyIcon /> },
    { label: "Adj. to Balance (±)", value: money(adjToBalanceTotal), icon: <AttachMoneyIcon /> },
    { label: "Invoice Total (Effective)", value: money(invoiceEffective), icon: <AttachMoneyIcon /> },
    { label: "Initial Payment", value: money(initialPayment), icon: <PaidIcon /> },
    { label: "Total Paid (Installments Only)", value: money(validTotalPaid), icon: <PaidIcon /> },
    { label: "Remaining Balance", value: money(remainingBalance), icon: <AttachMoneyIcon /> },
    { label: "Payments Left", value: isClosed ? 0 : futureMonths.length, icon: <CalendarMonthIcon /> },
    { label: "Amount Due", value: money(amountDue), icon: <AttachMoneyIcon /> },
    {
      label: "Months Past Due",
      value: isClosed ? "None" : (dueMonths.length || "None"),
      icon: <CalendarMonthIcon />,
    },
    {
      label: "Missed Months",
      value:
        isClosed || !dueMonths.length
          ? "None"
          : dueMonths[0].label === dueMonths[dueMonths.length - 1].label
          ? dueMonths[0].label // one month: say it once ("November 2026")
          : `${dueMonths[0].label} – ${dueMonths[dueMonths.length - 1].label}`,
      icon: <CalendarMonthIcon />,
    },
    { label: "Last Payment", value: getLastPaymentDisplay(), icon: <AccessTimeIcon /> },
  ];

  const progress =
    invoiceEffective > 0
      ? ((initialPayment + validTotalPaid) / invoiceEffective) * 100
      : 0;
  const statusColor = isClosed ? "default" : isPaused ? "warning" : "success";

  const isPaidInFull = remainingBalance <= 0;

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
      <Card elevation={3} sx={{ borderRadius: 3, mb: 4 }}>
        <CardContent>
          <Box display="flex" alignItems="center" justifyContent="space-between" mb={1}>
            <Typography variant="h6" fontWeight="bold">
              Billing Overview
            </Typography>

            {/* ✅ Status + Paid-in-Full Chips */}
            <Stack direction="row" spacing={1}>
              <Chip
                label={status.toUpperCase()}
                color={statusColor}
                variant={isPaused ? "filled" : "outlined"}
                size="small"
              />
              {isPaidInFull && (
                <Chip
                  label="PAID IN FULL"
                  color="success"
                  variant="filled"
                  size="small"
                />
              )}
            </Stack>
          </Box>

          <Box sx={{ mb: 3 }}>
            <Typography variant="body2" color="text.secondary" gutterBottom>
              Payment Progress (vs Effective Invoice Total)
            </Typography>
            <Box display="flex" alignItems="center" gap={2}>
              <Box sx={{ flexGrow: 1 }}>
                <LinearProgress
                  variant="determinate"
                  value={Math.max(0, Math.min(100, progress))}
                  sx={{ height: 10, borderRadius: 5 }}
                />
              </Box>
              <Typography variant="body2" fontWeight="bold">
                {Math.round(Math.max(0, Math.min(100, progress)))}%
              </Typography>
            </Box>
          </Box>

          <Grid container spacing={2}>
            {rows.map((row, index) => (
              <Grid item xs={12} sm={6} key={index}>
                <Box
                  display="flex"
                  alignItems="flex-start"
                  gap={1.5}
                  p={1}
                  borderRadius={2}
                  sx={{
                    transition: "0.2s",
                    "&:hover": {
                      backgroundColor: "#f9f9f9",
                      transform: "translateY(-2px)",
                      boxShadow: 2,
                    },
                  }}
                >
                  <Box color="primary.main" mt={0.5}>
                    {row.icon}
                  </Box>
                  <Box>
                    <Typography variant="body2" color="text.secondary">
                      {row.label}
                    </Typography>
                    <Typography variant="body1" fontWeight="500">
                      {row.value}
                    </Typography>
                  </Box>
                </Box>
              </Grid>
            ))}
          </Grid>

          {/* ===== Compact Expected Due Schedule ===== */}
          {!isClosed && !isPaused && expectedSegments.length > 0 && (
            <>
              <Divider sx={{ my: 2 }} />
              <Typography variant="subtitle1" fontWeight={700} gutterBottom>
                Expected Due Schedule
              </Typography>
              <Stack spacing={0.8}>
                {expectedSegments.map((seg, idx) => (
                  <Box
                    key={idx}
                    sx={{
                      display: "grid",
                      gridTemplateColumns: { xs: "1fr auto auto", sm: "1fr auto auto" },
                      gap: 1,
                      alignItems: "center",
                      p: 1,
                      borderRadius: 1.5,
                      bgcolor: "background.default",
                      border: "1px solid",
                      borderColor: "divider",
                    }}
                    title={seg.monthsList.join(", ")}
                  >
                    <Typography variant="body2">
                      {seg.from === seg.to ? seg.from : `${seg.from} – ${seg.to}`}
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>
                      ${seg.amount.toLocaleString()}/mo
                    </Typography>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={`${seg.count} mo`}
                      sx={{ ml: "auto" }}
                    />
                  </Box>
                ))}
              </Stack>
            </>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}