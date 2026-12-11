import React, { useEffect, useState } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Button,
  TextField,
  Alert,
  CircularProgress,
  Stack,
} from "@mui/material";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  getAuth,
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
} from "firebase/auth";
import verticalLogo from "../assets/Vertical Logo ENG.png"; // ✅ your logo

const MIN_LEN = 6;

// 🎨 Brand colors
const FEDERAL_BLUE = "#000C66";
const PERSIAN_GREEN = "#17A398";

export default function ActionHandler() {
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const auth = getAuth();

  const mode = sp.get("mode");
  const oobCode = sp.get("oobCode");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [, setEmail] = useState(""); // kept for the verify flow; not shown

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resetDone, setResetDone] = useState(false);

  const tooShort = newPassword.length > 0 && newPassword.length < MIN_LEN;
  const mismatch =
    confirmPassword.length > 0 && confirmPassword !== newPassword;
  const canSubmit =
    !resetDone && !loading && !!oobCode && newPassword.length >= MIN_LEN && !mismatch;

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setError("");
      setInfo("");
      setLoading(true);

      try {
        if (!mode || !oobCode) {
          setError("Invalid or missing action parameters.");
          return;
        }

        if (mode === "verifyEmail") {
          let emailFromCode = "";
          try {
            const check = await checkActionCode(auth, oobCode);
            emailFromCode = check?.data?.email || "";
            if (!cancelled) setEmail(emailFromCode);
          } catch {
            setError("This verification link is invalid or expired.");
            return;
          }

          try {
            await applyActionCode(auth, oobCode);
          } catch {
            setError("We couldn't verify your email. The link may be expired.");
            return;
          }

          // Sign-in is with the firm Google account only: no password to set.
          if (!cancelled) setInfo("Email verified. Sign in with your firm Google account.");
        }

        if (mode === "resetPassword") {
          setInfo("Enter a new password to complete the reset.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    run();
    return () => {
      cancelled = true;
    };
  }, [mode, oobCode, auth]);

  async function handleDoReset(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (!oobCode) throw new Error("Missing reset code.");
      if (newPassword.length < MIN_LEN)
        throw new Error(`Password must be at least ${MIN_LEN} characters.`);
      if (newPassword !== confirmPassword)
        throw new Error("Passwords do not match.");

      await confirmPasswordReset(auth, oobCode, newPassword);
      setResetDone(true);
      setInfo("Password reset complete. Redirecting to login…");
      setTimeout(() => navigate("/login"), 3000);
    } catch (e) {
      setError(e?.message || "Failed to reset password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Box
      sx={{
        minHeight: "100vh",
        backgroundImage: "linear-gradient(135deg, #000C66 0%, #17A398 100%)", // ✅ gradient only
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 2,
      }}
    >
      <Card
        sx={{
          maxWidth: 540,
          width: "100%",
          borderRadius: 3,
          background: "#fff",
          boxShadow: "0 10px 25px rgba(0,0,0,0.1)",
        }}
      >
        <CardContent sx={{ p: 4 }}>
          {/* ✅ Brand header with vertical logo */}
          <Stack alignItems="center" spacing={1.5} sx={{ mb: 2 }}>
            <Box
              component="img"
              src={verticalLogo}
              alt="Rahman Law"
              sx={{
                height: 80,
                width: "auto",
                objectFit: "contain",
                filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.15))",
              }}
            />
          </Stack>

          <Typography
            variant="h5"
            fontWeight={800}
            sx={{
              mb: 1,
              color: FEDERAL_BLUE,
              letterSpacing: 0.2,
              textAlign: "center",
            }}
          >
            {mode === "verifyEmail" && "Verify your email"}
            {mode === "resetPassword" && "Reset your password"}
          </Typography>

          {loading && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 2 }}>
              <CircularProgress size={20} />
              <Typography>Working…</Typography>
            </Box>
          )}

          {!loading && error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {error}
            </Alert>
          )}

          {!loading && !error && info && (
            <Alert severity="success" sx={{ mt: 2 }}>
              {info}
            </Alert>
          )}

          {/* After verify: back to sign-in (Google) */}
          {!loading && !error && mode === "verifyEmail" && (
            <Box sx={{ display: "flex", justifyContent: "center", mt: 3 }}>
              <Button
                variant="contained"
                onClick={() => navigate("/login")}
                sx={{
                  textTransform: "none",
                  fontWeight: 700,
                  px: 3,
                  bgcolor: PERSIAN_GREEN,
                  "&:hover": { bgcolor: "#12867D" },
                }}
              >
                Go to sign in
              </Button>
            </Box>
          )}

          {/* Inline password reset */}
          {!loading && !error && mode === "resetPassword" && (
            <Box
              component="form"
              onSubmit={handleDoReset}
              sx={{ mt: 3, display: "grid", gap: 2 }}
            >
              <Typography variant="body2" color="text.secondary">
                Choose a strong password. Minimum {MIN_LEN} characters.
              </Typography>

              <TextField
                type="password"
                label="New password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                fullWidth
                error={tooShort}
                helperText={tooShort ? `Must be at least ${MIN_LEN} characters.` : " "}
              />
              <TextField
                type="password"
                label="Confirm new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                fullWidth
                error={mismatch}
                helperText={mismatch ? "Passwords do not match." : " "}
              />

              <Button
                type="submit"
                variant="contained"
                disabled={!canSubmit}
                sx={{
                  textTransform: "none",
                  fontWeight: 700,
                  px: 3,
                  bgcolor: PERSIAN_GREEN,
                  "&:hover": { bgcolor: "#12867D" },
                }}
              >
                {resetDone ? "Password Updated" : "Update Password"}
              </Button>
            </Box>
          )}
        </CardContent>
      </Card>
    </Box>
  );
}