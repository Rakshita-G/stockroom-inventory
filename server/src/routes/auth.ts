import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { issueAccessToken, verifyPassword } from '../lib/auth.js';

const router = Router();

router.post('/login', async (req, res) => {
  const { companyId, employeeCode, password } = req.body ?? {};
  if (typeof companyId !== 'string' || !companyId.trim()
    || typeof employeeCode !== 'string' || !employeeCode.trim()
    || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'companyId, employeeCode and password are required.' });
  }

  try {
    const staff = await prisma.staff.findFirst({
      where: {
        companyId: companyId.trim(),
        employeeCode: employeeCode.trim(),
        isActive: true,
      },
      select: { id: true, companyId: true, passwordHash: true },
    });
    if (!staff?.passwordHash || !await verifyPassword(password, staff.passwordHash)) {
      return res.status(401).json({ error: 'Invalid company, employee code or password.' });
    }

    return res.json({ accessToken: issueAccessToken(staff.id, staff.companyId), tokenType: 'Bearer', expiresIn: 28800 });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(503).json({ error: 'Authentication is unavailable. Check JWT_SECRET and database settings.' });
  }
});

export default router;
