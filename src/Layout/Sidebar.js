// src/Layout/Sidebar.js
// Main navigation, grouped by what people come to do:
//   Home / Clients · Work (billing team) · Insights · Team (leads) · Admin
// Work items show live counts of what is waiting (from WorkQueueProvider).
import React from "react";
import { Drawer, List, ListItemButton, ListItemIcon, ListItemText, Box, Tooltip, IconButton, Typography, Badge } from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import SpaceDashboardRounded from "@mui/icons-material/SpaceDashboardRounded";
import PeopleAltRounded from "@mui/icons-material/PeopleAltRounded";
import PhoneInTalkRounded from "@mui/icons-material/PhoneInTalkRounded";
import EventAvailableRounded from "@mui/icons-material/EventAvailableRounded";
import CreditCardOffRounded from "@mui/icons-material/CreditCardOffRounded";
import AccountBalanceWalletRounded from "@mui/icons-material/AccountBalanceWalletRounded";
import PlaylistAddCheckRounded from "@mui/icons-material/PlaylistAddCheckRounded";
import RuleRounded from "@mui/icons-material/RuleRounded";
import FactCheckRounded from "@mui/icons-material/FactCheckRounded";
import PersonOffRounded from "@mui/icons-material/PersonOffRounded";
import InsightsRounded from "@mui/icons-material/InsightsRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import AssignmentIndRounded from "@mui/icons-material/AssignmentIndRounded";
import ManageAccountsRounded from "@mui/icons-material/ManageAccountsRounded";
import PersonAddAlt1Rounded from "@mui/icons-material/PersonAddAlt1Rounded";
import ChevronLeftRounded from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import { NavLink, Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { FEATURES } from "../config/features";
import { useWorkQueue } from "../data/WorkQueueProvider";
import { useTasks } from "../tasks/TasksProvider";
import { BRAND } from "../theme/brand";
import { ReactComponent as LogoMono } from "../assets/rahman-law-logo-mono.svg";

export const DRAWER_W = 248;
export const COLLAPSED_W = 68;

function useSections() {
  const { canSee } = useAuth();
  const { counts } = useWorkQueue();
  const { mine } = useTasks();
  const keep = (items) => items.filter((i) => canSee(i.section));
  const s = [
    {
      title: null,
      items: keep([
        { section: "home", text: "Home", icon: <SpaceDashboardRounded />, to: "/dashboard", hint: "Today at a glance and what needs attention" },
        { section: "clients", text: "Clients", icon: <PeopleAltRounded />, to: "/clients", match: ["/clients", "/client/"], hint: "Search clients and open their profile" },
      ]),
    },
    {
      title: "Work",
      items: keep([
        { section: "tasks", text: "My tasks", icon: <AssignmentIndRounded />, to: "/my-tasks", badge: mine.length, hint: "Work your team lead assigned to you" },
        { section: "followups", text: "Follow-ups", icon: <PhoneInTalkRounded />, to: "/follow-ups", badge: counts.followUpsOpen, hint: "Clients who missed this month's payment" },
        { section: "promises", text: "Promised payments", icon: <EventAvailableRounded />, to: "/promised-payments", badge: counts.promisesToday, hint: "Promises due today and coming up" },
        { section: "failed", text: "Failed payments", icon: <CreditCardOffRounded />, to: "/failed-payments", badge: counts.failedOpen, hint: "Payments MyCase couldn't charge this month, not paid since" },
        { section: "initial", text: "Initial payments", icon: <AccountBalanceWalletRounded />, to: "/initial-payments", badge: counts.initialOpen, hint: "Initial payments not paid in full in MyCase" },
        { section: "casesetup", text: "Case Setup", icon: <PlaylistAddCheckRounded />, to: "/case-setup", badge: counts.caseSetupTotal, hint: "New MyCase cases, plans to set and links to fix" },
        { section: "review", text: "MyCase Review", icon: <RuleRounded />, to: "/mycase-review", badge: counts.reviewOpen, hint: "MyCase payments the sync could not place on its own" },
        { section: "dataquality", text: "Data quality", icon: <FactCheckRounded />, to: "/data-quality", badge: counts.dataQuality, hint: "Monthly amounts to confirm, plans that ended owing, queues to clear" },
        { section: "terminations", text: "Terminations", icon: <PersonOffRounded />, to: "/terminations", hint: "Clients attorneys are terminating: refund, letter, case packet" },
        ...(FEATURES.createClient ? [{ section: "casesetup", text: "Create client", icon: <PersonAddAlt1Rounded />, to: "/create-client" }] : []),
      ]),
    },
    { title: "Insights", items: keep([{ section: "reports", text: "Reports", icon: <InsightsRounded />, to: "/reports", hint: "Past due, collections, payments, MyCase" }]) },
    { title: "Team", items: keep([{ section: "team", text: "Team performance", icon: <GroupsRounded />, to: "/team", hint: "How each team member is doing" }]) },
    { title: "Admin", items: keep([{ section: "users", text: "Users & roles", icon: <ManageAccountsRounded />, to: "/admin/users", match: ["/admin", "/register"], hint: "Invite people, make roles and set what each can see" }]) },
  ];
  return s.filter((g) => g.items.length);
}

/* ------------------------------ liquid glass ------------------------------
   The menu floats over the page as a sheet of glass (design A, 12/02/2026): it blurs and
   brightens the brand colors drifting behind the app (GlassBackdrop, drawn by Layout.jsx),
   with a light edge on top and a soft shadow below. The open page is a raised, clearer glass
   lens with an orange glow. Light and dark mode each have their own glass. */
export const GUTTER = 12; // space around the floating glass

export function glass(dark) {
  return dark
    ? {
        ink: "#EDEEF7",
        ink2: alpha("#EDEEF7", 0.62),
        sheet: `linear-gradient(160deg, ${alpha("#2A2F5C", 0.55)}, ${alpha("#12152B", 0.35)})`,
        edge: alpha("#FFFFFF", 0.14),
        shine: alpha("#FFFFFF", 0.16),
        shadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.18)}, inset 0 0 22px ${alpha("#FFFFFF", 0.04)}, 0 22px 60px ${alpha("#000000", 0.45)}`,
        hover: alpha("#FFFFFF", 0.08),
        lens: `linear-gradient(160deg, ${alpha("#FFFFFF", 0.2)}, ${alpha("#FFFFFF", 0.08)})`,
        lensShadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.35)}, 0 6px 18px ${alpha("#000000", 0.35)}, 0 0 0 1px ${alpha("#FFFFFF", 0.14)}`,
        activeInk: "#FFFFFF",
        activeIcon: "#EE7A55",
        barShadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.14)}, 0 10px 30px ${alpha("#000000", 0.35)}`,
      }
    : {
        ink: "#2C3266",
        ink2: alpha("#0D1340", 0.5),
        sheet: `linear-gradient(160deg, ${alpha("#FFFFFF", 0.46)}, ${alpha("#FFFFFF", 0.18)})`,
        edge: alpha("#FFFFFF", 0.6),
        shine: alpha("#FFFFFF", 0.65),
        shadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.9)}, inset 0 -1px 0 ${alpha("#FFFFFF", 0.25)}, inset 0 0 22px ${alpha("#FFFFFF", 0.25)}, 0 22px 60px ${alpha("#0D1340", 0.16)}, 0 2px 6px ${alpha("#0D1340", 0.07)}`,
        hover: alpha("#FFFFFF", 0.42),
        lens: `linear-gradient(160deg, ${alpha("#FFFFFF", 0.88)}, ${alpha("#FFFFFF", 0.52)})`,
        lensShadow: `inset 0 1px 0 #FFFFFF, 0 6px 18px ${alpha(BRAND.blue, 0.14)}, 0 0 0 1px ${alpha("#FFFFFF", 0.8)}`,
        activeInk: BRAND.blue,
        activeIcon: BRAND.orange,
        barShadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.9)}, 0 10px 30px ${alpha("#0D1340", 0.08)}, 0 1px 3px ${alpha("#0D1340", 0.05)}`,
      };
}

const EASE = "cubic-bezier(.22,1,.36,1)";

export default function Sidebar({ open, onToggle }) {
  const sections = useSections();
  const location = useLocation();
  const theme = useTheme();
  const g = glass(theme.palette.mode === "dark");
  const width = open ? DRAWER_W : COLLAPSED_W;
  const isActive = (item) => (item.match || [item.to]).some((p) => location.pathname === p || location.pathname.startsWith(p.endsWith("/") ? p : `${p}/`));

  return (
    <Drawer
      variant="permanent"
      sx={{
        width: width + GUTTER * 2,
        flexShrink: 0,
        transition: `width .45s ${EASE}`,
        "& .MuiDrawer-paper": {
          width,
          height: `calc(100% - ${GUTTER * 2}px)`,
          top: GUTTER,
          left: GUTTER,
          overflow: "visible",
          border: `1px solid ${g.edge}`,
          borderRadius: "28px",
          color: g.ink,
          background: g.sheet,
          backdropFilter: "blur(28px) saturate(185%)",
          WebkitBackdropFilter: "blur(28px) saturate(185%)",
          boxShadow: g.shadow,
          transition: `width .45s ${EASE}`,
          display: "flex",
          flexDirection: "column",
          // Specular light across the top of the glass
          "&::before": {
            content: "\"\"",
            position: "absolute",
            inset: 0,
            borderRadius: "inherit",
            pointerEvents: "none",
            background: `radial-gradient(120% 55% at 20% 0%, ${g.shine}, transparent 45%), linear-gradient(115deg, transparent 35%, ${alpha("#FFFFFF", 0.12)} 48%, transparent 60%)`,
          },
        },
      }}
    >
      {/* Collapse / expand, on the edge of the glass */}
      <Tooltip title={open ? "Collapse menu" : "Expand menu"} placement="right">
        <IconButton
          onClick={onToggle}
          size="small"
          aria-label={open ? "Collapse menu" : "Expand menu"}
          sx={{
            position: "absolute",
            right: -14,
            top: 28,
            zIndex: 2,
            width: 28,
            height: 28,
            color: g.ink,
            bgcolor: alpha(theme.palette.background.paper, 0.8),
            backdropFilter: "blur(10px)",
            border: `1px solid ${g.edge}`,
            boxShadow: `0 6px 16px ${alpha("#0D1340", 0.15)}`,
            "&:hover": { bgcolor: theme.palette.background.paper },
          }}
        >
          {open ? <ChevronLeftRounded fontSize="small" /> : <ChevronRightRounded fontSize="small" />}
        </IconButton>
      </Tooltip>

      {/* Logo */}
      <Box
        component={Link}
        to="/dashboard"
        aria-label="Home"
        sx={{ position: "relative", display: "flex", alignItems: "center", justifyContent: open ? "flex-start" : "center", px: open ? 2.5 : 0, pt: 2.5, pb: 2, color: g.activeInk, textDecoration: "none" }}
      >
        {open ? (
          <Box sx={{ display: "flex", flexDirection: "column" }}>
            <LogoMono style={{ height: 36, width: "auto" }} aria-hidden="true" />
            <Typography sx={{ mt: 0.75, fontSize: 10.5, fontWeight: 800, letterSpacing: "0.16em", textTransform: "uppercase", color: g.ink2 }}>
              Collections
            </Typography>
          </Box>
        ) : (
          <LogoMono viewBox="0 0 58 56" style={{ height: 32, width: 34 }} aria-hidden="true" />
        )}
      </Box>

      <Box sx={{ position: "relative", flex: 1, overflowY: "auto", overflowX: "hidden", px: 0.5, pb: 1.5, scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}>
        {sections.map((sec, i) => (
          <Box key={sec.title || i} sx={{ mt: i ? 1.5 : 0.25 }}>
            {sec.title &&
              (open ? (
                <Typography sx={{ px: 2.25, pb: 0.5, fontSize: 10.5, fontWeight: 800, letterSpacing: "0.16em", textTransform: "uppercase", color: g.ink2 }}>
                  {sec.title}
                </Typography>
              ) : (
                <Box sx={{ mx: 2.25, mb: 1, borderTop: `1px solid ${g.edge}` }} />
              ))}
            <List dense disablePadding>
              {sec.items.map((item) => {
                const active = isActive(item);
                const badge = Number(item.badge || 0);
                const btn = (
                  <ListItemButton
                    key={item.to}
                    component={NavLink}
                    to={item.to}
                    aria-current={active ? "page" : undefined}
                    sx={{
                      mx: 0.75,
                      my: 0.375,
                      minHeight: 42,
                      borderRadius: "15px",
                      px: open ? 1.5 : 0,
                      justifyContent: open ? "flex-start" : "center",
                      position: "relative",
                      color: active ? g.activeInk : g.ink,
                      background: active ? g.lens : "transparent",
                      boxShadow: active ? g.lensShadow : "none",
                      transition: `background .25s, color .25s, transform .25s ${EASE}`,
                      "& .MuiListItemIcon-root": { color: active ? g.activeIcon : "inherit", opacity: active ? 1 : 0.8 },
                      // Orange glow under the active lens
                      "&::after": active
                        ? { content: "\"\"", position: "absolute", left: "18%", right: "18%", bottom: -6, height: 10, borderRadius: "50%", bgcolor: alpha(BRAND.orange, 0.35), filter: "blur(8px)", zIndex: -1 }
                        : {},
                      "&:hover": { background: active ? g.lens : g.hover, transform: open && !active ? "translateX(2px)" : "none" },
                      "&.Mui-focusVisible": { outline: `2px solid ${alpha(BRAND.orange, 0.6)}` },
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: open ? 38 : 0, justifyContent: "center" }}>
                      {open ? item.icon : <Badge color="secondary" variant="dot" invisible={!badge}>{item.icon}</Badge>}
                    </ListItemIcon>
                    {open && <ListItemText primary={item.text} primaryTypographyProps={{ fontWeight: active ? 800 : 700, fontSize: 14, noWrap: true }} />}
                    {open && badge > 0 && (
                      <Box
                        component="span"
                        sx={{
                          ml: 1, minWidth: 24, height: 22, px: 0.875, borderRadius: 11, color: "#fff", fontSize: 11.5, fontWeight: 800,
                          display: "inline-flex", alignItems: "center", justifyContent: "center",
                          background: `linear-gradient(160deg, #E7663C, ${BRAND.orange})`,
                          boxShadow: `inset 0 1px 0 ${alpha("#FFFFFF", 0.4)}, 0 3px 8px ${alpha(BRAND.orange, 0.35)}`,
                        }}
                      >
                        {badge > 999 ? "999+" : badge}
                      </Box>
                    )}
                  </ListItemButton>
                );
                return open ? (
                  <Tooltip key={item.to} title={item.hint || ""} placement="right" enterDelay={700} disableHoverListener={!item.hint}>
                    {btn}
                  </Tooltip>
                ) : (
                  <Tooltip key={item.to} title={badge ? `${item.text} (${badge})` : item.text} placement="right">
                    {btn}
                  </Tooltip>
                );
              })}
            </List>
          </Box>
        ))}
      </Box>
    </Drawer>
  );
}

/** Slow brand-colored light behind the whole app, for the glass to pick up. */
export function GlassBackdrop() {
  const theme = useTheme();
  const dark = theme.palette.mode === "dark";
  const blob = (sx) => ({ position: "absolute", borderRadius: "50%", filter: "blur(80px)", ...sx });
  return (
    <Box
      aria-hidden
      sx={{
        position: "fixed",
        inset: 0,
        zIndex: 0,
        overflow: "hidden",
        pointerEvents: "none",
        "@keyframes glassDrift": { to: { transform: "translate(80px, 60px) scale(1.15)" } },
        "& > span": { animation: "glassDrift 26s ease-in-out infinite alternate" },
        "@media (prefers-reduced-motion: reduce)": { "& > span": { animation: "none" } },
      }}
    >
      <Box component="span" sx={blob({ width: 520, height: 520, left: -160, top: -140, bgcolor: dark ? "#2A37B8" : "#3542C4", opacity: dark ? 0.35 : 0.32 })} />
      <Box component="span" sx={blob({ width: 420, height: 420, left: 80, bottom: -180, bgcolor: BRAND.orange, opacity: dark ? 0.22 : 0.3, animationDuration: "32s !important" })} />
      <Box component="span" sx={blob({ width: 480, height: 480, right: -140, top: "25%", bgcolor: BRAND.green, opacity: dark ? 0.18 : 0.22, animationDuration: "38s !important" })} />
    </Box>
  );
}
