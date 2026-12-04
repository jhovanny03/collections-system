// src/auth/SectionRoute.jsx
// A page only for roles that can see its section (src/auth/sections.js).
import React from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "./useAuth";

export default function SectionRoute({ section, children }) {
  const { loading, canSee } = useAuth();
  if (loading) return null;
  if (!canSee(section)) return <Navigate to={section === "home" ? "/clients" : "/dashboard"} replace />;
  return children;
}
