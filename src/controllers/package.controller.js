import { archivePackage, createPackage, getPackage, listPackages, replacePackageItems, setPackageStatus, updatePackage } from "../services/package.service.js";

// List paket punya pagination agar katalog admin tetap kebaca saat datanya nambah.
export async function listPackagesController(req, res) { return res.json({ data: await listPackages(req.query) }); }
// Detail paket ngasih komposisi produk dan jumlahnya dari server.
export async function getPackageController(req, res) { return res.json({ data: { package: await getPackage(req.params.packageId) } }); }
// Buat paket sekaligus komposisi awal dalam satu transaksi.
export async function createPackageController(req, res) { return res.status(201).json({ data: { package: await createPackage(req.body) } }); }
// Edit metadata paket tidak mengubah data produk fisik.
export async function updatePackageController(req, res) { return res.json({ data: { package: await updatePackage(req.params.packageId, req.body) } }); }
// Ganti komposisi dilakukan atomik supaya nggak ada keadaan setengah tersimpan.
export async function replacePackageItemsController(req, res) { return res.json({ data: { package: await replacePackageItems(req.params.packageId, req.body) } }); }
// Aktivasi hanya lolos kalau komposisi dan semua produknya valid.
export async function setPackageStatusController(req, res) { return res.json({ data: { package: await setPackageStatus(req.params.packageId, req.body?.isActive) } }); }
// Arsip paket tetap menyimpan data lama untuk audit dan riwayat transaksi nanti.
export async function archivePackageController(req, res) { return res.json({ data: { package: await archivePackage(req.params.packageId) } }); }
