import { asDate } from "../utils/dates";
import React, { useState } from "react";
import {
  Typography,
  Box,
  TextField,
  Button,
  IconButton,
  Dialog,
  Alert,
  Snackbar,
  Slide,
  List,
  ListItem,
  ListItemText,
} from "@mui/material";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import { doc, updateDoc } from "firebase/firestore";
import db from "../firebase";

export default function InstallmentSettings({ client, setClient }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [startDate, setStartDate] = useState("");
  const [duration, setDuration] = useState("");
  const [note, setNote] = useState("");
  const [editIndex, setEditIndex] = useState(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const openNewSchedule = () => {
    setAmount("");
    setStartDate("");
    setDuration("");
    setNote("");
    setEditIndex(null);
    setModalOpen(true);
    setError("");
  };

  const formatDate = (str) =>
    asDate(str).toLocaleDateString("default", {
      month: "long",
      year: "numeric",
    });

  const addMonths = (dateStr, months) => {
    const date = asDate(dateStr);
    date.setMonth(date.getMonth() + months);
    return date.toISOString().split("T")[0];
  };

  const handleSave = async () => {
    const parsedAmount = parseFloat(amount);
    const parsedDuration = parseInt(duration);

    const y = Number(String(startDate).slice(0, 4));
    if (startDate && (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || y < 2015 || y > 2040)) {
      setError("Check the start date: the year must be between 2015 and 2040.");
      return;
    }
    if (!parsedAmount || !startDate || !parsedDuration) {
      setError("All fields are required.");
      return;
    }

    const newStart = startDate;
    const newEnd = addMonths(startDate, parsedDuration);

    let schedule = [...(client.installmentSchedule || [])];

    const newEntry = {
      amount: parsedAmount,
      start: newStart,
      end: newEnd,
      note: note.trim() || "",
    };

    if (editIndex !== null) {
      schedule[editIndex] = newEntry;
    } else {
      schedule.push(newEntry);
    }

    schedule.sort((a, b) => asDate(a.start) - asDate(b.start));

    const nowIso = new Date().toISOString();       // NEW (opcional: para “Last Client Today”)
    const clientRef = doc(db, "clients", client.id);
    await updateDoc(clientRef, {
      installmentSchedule: schedule,
      updatedAt: nowIso,                            // NEW
      lastChangeAt: nowIso,                         // NEW
      lastActivity: "edited",                       // NEW
    });

    setClient((prev) => ({ ...prev, installmentSchedule: schedule }));
    setModalOpen(false);
    setSuccess(true);
  };

  const handleEdit = (index) => {
    const item = client.installmentSchedule[index];
    setAmount(item.amount);
    // The date box only shows a plain YYYY-MM-DD value.
    setStartDate(String(item.start || "").slice(0, 10));
    setDuration(
      Math.max(
        1,
        Math.round(
          (asDate(item.end) - asDate(item.start)) /
            (1000 * 60 * 60 * 24 * 30)
        )
      )
    );
    setNote(item.note || "");
    setEditIndex(index);
    setModalOpen(true);
    setError("");
  };

  const handleDelete = async (index) => {
    if (!window.confirm("Are you sure you want to delete this entry?")) return;

    const updated = [...client.installmentSchedule];
    updated.splice(index, 1);

    const nowIso = new Date().toISOString();       // NEW
    const clientRef = doc(db, "clients", client.id);
    await updateDoc(clientRef, {
      installmentSchedule: updated,
      updatedAt: nowIso,                            // NEW
      lastChangeAt: nowIso,                         // NEW
      lastActivity: "edited",                       // NEW
    });

    setClient((prev) => ({ ...prev, installmentSchedule: updated }));
  };

  return (
    <Box mb={4}>
      <Typography variant="h6" fontWeight="bold" gutterBottom>
        Installment Settings
      </Typography>

      <List>
        {(client.installmentSchedule || []).map((item, index) => (
          <ListItem
            key={index}
            secondaryAction={
              <>
                <IconButton onClick={() => handleEdit(index)}>
                  <EditIcon />
                </IconButton>
                <IconButton onClick={() => handleDelete(index)}>
                  <DeleteIcon />
                </IconButton>
              </>
            }
          >
            <ListItemText
              primary={`$${item.amount.toLocaleString()} per month`}
              secondary={
                <>
                  {`From ${formatDate(item.start)} to ${formatDate(item.end)}`}
                  {item.note ? (
                    <>
                      <br />
                      <em>Note: {item.note}</em>
                    </>
                  ) : null}
                </>
              } 
            />
          </ListItem>
        ))}
      </List>

      <Button
        variant="contained"
        startIcon={<AddIcon />}
        onClick={openNewSchedule}
      >
        Add Installment Schedule
      </Button>

      {/* A standard dialog (as on every other form): the browser's date picker opens
          above it; the old free-floating modal could cover it in some browsers. */}
      <Dialog open={modalOpen} onClose={() => setModalOpen(false)} maxWidth="xs" fullWidth>
        <Box sx={{ p: 3 }}>
          <Box
            display="flex"
            justifyContent="space-between"
            alignItems="center"
            mb={2}
          >
            <Typography variant="h6">
              {editIndex !== null ? "Edit" : "New"} Installment Range
            </Typography>
            <IconButton onClick={() => setModalOpen(false)}>
              <CloseIcon />
            </IconButton>
          </Box>

          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}

          <TextField
            fullWidth
            type="number"
            label="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            sx={{ mb: 2 }}
          />

          <TextField
            fullWidth
            type="date"
            label="Start Date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            InputLabelProps={{ shrink: true }}
            // A 4-digit year only (the browser allows up to 6, which saved "20225-02-15").
            inputProps={{ min: "2015-01-01", max: "2040-12-31" }}
            helperText="Pick it on the calendar, or type month / day / year."
            sx={{ mb: 2 }}
          />

          <TextField
            fullWidth
            type="number"
            label="# of Months"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            sx={{ mb: 3 }}
          />

          {/* NEW: campo de nota */}
          <TextField
            fullWidth
            label="Note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            multiline
            minRows={2}
            placeholder="Add a short note about this schedule…"
            sx={{ mb: 3 }}
          />

          <Button variant="contained" onClick={handleSave} fullWidth>
            Save
          </Button>
        </Box>
      </Dialog>

      <Snackbar
        open={success}
        autoHideDuration={3000}
        onClose={() => setSuccess(false)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        TransitionComponent={(props) => <Slide {...props} direction="up" />}
      >
        <Alert
          onClose={() => setSuccess(false)}
          severity="success"
          sx={{ width: "100%" }}
        >
          ✅ Installment schedule updated!
        </Alert>
      </Snackbar>
    </Box>
  );
}
