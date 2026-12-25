import express from 'express';
import cors from 'cors';
import stockLedgerRouter from './routes/stockledger.js';
import countsRouter from './routes/counts.js';

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api', stockLedgerRouter);
app.use('/api', countsRouter);

const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});