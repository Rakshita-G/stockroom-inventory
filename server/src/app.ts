import express from 'express';
import cors from 'cors';
import stockLedgerRouter from './routes/stockledger.js';
import receivingRouter from './routes/receiving.js';

export const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api', stockLedgerRouter);
app.use('/api', receivingRouter);
