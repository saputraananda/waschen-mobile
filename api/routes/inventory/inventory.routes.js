import express from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { applyWorkOutlet } from '../../middleware/workOutlet.js';
import { getWorkOutlets } from '../../controllers/produksi/workOutlet.controller.js';
import { listMyStock, saveOpname } from '../../controllers/inventory/inventory.controller.js';

const router = express.Router();
router.use(requireAuth);
router.use(applyWorkOutlet); // outlet pilihan (karyawan backup)
router.get('/outlets', getWorkOutlets);
router.get('/mine', listMyStock);
router.post('/opname', saveOpname);

export default router;
