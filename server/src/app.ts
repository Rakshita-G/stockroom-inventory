import express from 'express';
import cors from 'cors';
import stockLedgerRouter from './routes/stockledger.js';
import receivingRouter from './routes/receiving.js';
import authRouter from './routes/auth.js';
import countsRouter from './routes/counts.js';
import offcutsRouter from './routes/offcuts.js';
import regradesRouter from './routes/regrades.js';
import liveStockRouter from './routes/liveStock.js';
import workspaceRouter from './routes/workspace.js';
import itemImportRouter from './routes/itemImport.js';
import transfersRouter from './routes/transfers.js';

export const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/live-stock', liveStockRouter);
app.use('/api/workspace', workspaceRouter);
app.use('/api/item-import', itemImportRouter);
app.use('/api', stockLedgerRouter);
app.use('/api', receivingRouter);
app.use('/api', countsRouter);
app.use('/api', offcutsRouter);

app.use('/api', regradesRouter);
app.use('/api', transfersRouter);
