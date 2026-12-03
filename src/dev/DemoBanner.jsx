// src/dev/DemoBanner.jsx
// Local demo only: who you are signed in as, and links to be someone else.
import React from "react";
import { Box, Link, Typography } from "@mui/material";
import { DEMO_PEOPLE, demoPerson } from "./localDemo";

export default function DemoBanner() {
  const me = demoPerson();
  return (
    <Box sx={{ position: "fixed", right: 12, bottom: 12, zIndex: 2000, px: 1.5, py: 1, borderRadius: 2, bgcolor: "#000C66", color: "#fff", boxShadow: 6, maxWidth: 360 }}>
      <Typography variant="caption" fontWeight={800} display="block">
        LOCAL DEMO · made-up data · {DEMO_PEOPLE[me].label}
      </Typography>
      <Typography variant="caption" component="div">
        Be:{" "}
        {Object.entries(DEMO_PEOPLE).filter(([k]) => k !== me).map(([k, p], i) => (
          <React.Fragment key={k}>
            {i > 0 && " · "}
            <Link href={`${window.location.pathname}?as=${k}`} sx={{ color: "#9FE3DA" }}>{p.label.split(" (")[0]}</Link>
          </React.Fragment>
        ))}
      </Typography>
    </Box>
  );
}
