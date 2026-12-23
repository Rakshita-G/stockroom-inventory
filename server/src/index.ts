import express from 'express';
import cors from 'cors';
import stockLedgerRouter from './routes/stockledger.js';

const app = express();

app.use(cors());
app.use(express.json());

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Stock Ledger APIs
app.use('/api', stockLedgerRouter);

const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});