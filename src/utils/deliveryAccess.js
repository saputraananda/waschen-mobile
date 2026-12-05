/**
 * Akses menu Delivery di Waschen Mobile.
 * - Tim Delivery & Daily Worker: langsung masuk.
 * - Tim lain (Frontliner, Cuci, Setrika, Packing): boleh membuka, tapi konfirmasi dulu
 *   (sama seperti pindah tahap di QC Produksi).
 */
export const DELIVERY_ROLES = ['Delivery Staff', 'Daily Worker'];
export const DELIVERY_CROSS_ROLES = ['Frontliner', 'Washing Staff', 'Ironing Staff', 'Packing Staff'];

export const canOpenDelivery = (role) => DELIVERY_ROLES.includes(role) || DELIVERY_CROSS_ROLES.includes(role);
export const needsDeliveryConfirm = (role) => DELIVERY_CROSS_ROLES.includes(role);
