const BFG_EXEC_URL =
  'https://script.google.com/macros/s/AKfycbygGbtpB1HZiQG2rPPUYHNJ8mTGmHS-dwN6tudqSdU17Ih4s9Itv5lfGlrwrdmmivqmmg/exec';

const BFG_CATALOG = [
  { id: 'P001', slug: 'rosewater-toner', name: 'Rosewater Hydrating Toner', price: 390 },
  { id: 'P002', slug: 'vitamin-c-serum', name: 'Glow Boost Vitamin C Serum', price: 290 },
  { id: 'P003', slug: 'hyaluronic-gel-cream', name: 'Hyaluronic Moisture Gel Cream', price: 399 },
  { id: 'P004', slug: 'micellar-cleansing-water', name: 'Gentle Micellar Cleansing Water', price: 199 },
  { id: 'P005', slug: 'tone-up-sunscreen', name: 'UV Velvet Tone-Up Sunscreen SPF50+ PA++++', price: 349 },
  { id: 'P006', slug: 'daily-uv-face-sunscreen', name: 'Daily UV Defense Sunscreen Fluid', price: 289 },
  { id: 'P007', slug: 'aloe-snail-sleeping-mask', name: 'Soothing Aloe & Snail Sleeping Mask', price: 189 },
  { id: 'P008', slug: 'ceramide-barrier-lotion', name: 'Ceramide Barrier Repair Lotion', price: 189 },
  { id: 'P009', slug: 'ceramide-barrier-lotion-large', name: 'Ceramide Barrier Repair Lotion', price: 389 },
  { id: 'P010', slug: 'cushion-foundation', name: 'Velvet Soft Cushion Foundation', price: 259 },
  { id: 'P011', slug: 'setting-powder', name: 'Silky Translucent Setting Powder', price: 179 },
  { id: 'P012', slug: 'coverage-concealer', name: 'Creamy Coverage Concealer', price: 199 },
  { id: 'P013', slug: 'silky-blush', name: 'Peachy Pink Silky Blush', price: 129 },
  { id: 'P014', slug: 'liquid-cheek-tint', name: 'Liquid Dewy Cheek Tint', price: 189 },
  { id: 'P015', slug: 'champagne-highlighter', name: 'Champagne Pearl Highlighter', price: 169 },
  { id: 'P016', slug: 'rose-eyeshadow-palette', name: 'Sweet Rose 9-Color Eyeshadow Palette', price: 390 },
  { id: 'P017', slug: 'waterproof-eyeliner', name: 'Super Slim Waterproof Eyeliner', price: 109 },
  { id: 'P018', slug: 'curl-lash-mascara', name: 'Long & Curl Lash Mascara', price: 129 },
  { id: 'P019', slug: 'feather-brow-pencil', name: 'Natural Feather Brow Pencil', price: 119 },
  { id: 'P020', slug: 'glossy-lip-tint', name: 'Juicy Glossy Lip Tint', price: 199 },
  { id: 'P021', slug: 'velvet-lip-cream', name: 'Soft Matte Velvet Lip Cream', price: 159 },
  { id: 'P022', slug: 'berry-lip-sleeping-mask', name: 'Overnight Berry Lip Sleeping Mask', price: 239 }
];

async function postToSheet(sheet, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  await fetch(BFG_EXEC_URL, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ sheet, items })
  });
}

async function syncBfgProductsToSheet() {
  const rawInv = JSON.parse(localStorage.getItem('bfg_inventory_v1') || '{}');
  const items = BFG_CATALOG
    .map(p => ({
      id: p.id,
      name: p.name,
      price: Number(p.price),
      stock: Math.max(0, Number(rawInv[p.slug] ?? 0))
    }))
    .filter(p => !/^BFG-/i.test(p.id) && !/^BFG-/i.test(p.name));

  await postToSheet('Products', items);
}

async function syncUserToSheet(user) {
  if (!user) return;
  const allOrders = JSON.parse(localStorage.getItem('bfg_orders_v1') || '[]');
  const purchaseHistory = (Array.isArray(allOrders) ? allOrders : [])
    .filter(order => order.userEmail === user.email)
    .flatMap(order => (Array.isArray(order.items) ? order.items : [])
      .map(item => String(item.name || ''))
      .filter(Boolean));
  const phoneText = user.phone ? `'${String(user.phone).replace(/^'+/, '')}` : '';

  await postToSheet('Customer', [
    {
      userId: String(user.userId || user.id || ''),
      username: String(user.username || user.name || ''),
      fullName: String(user.fullName || user.name || ''),
      email: String(user.email || ''),
      phone: phoneText,
      address: String(user.address || ''),
      province: String(user.province || ''),
      postalCode: String(user.postalCode || ''),
      role: String(user.role || 'customer'),
      lastLoginAt: new Date().toISOString(),
      purchaseHistory: purchaseHistory.join('\n')
    }
  ]);
}

async function completeOrderAndSync({ orderId, order, user, cartItems, shipping }) {
  const cleanOrderId = String(orderId || `ORD-${Date.now()}`).replace(/^BFG-/i, 'ORD-');
  const phoneText = shipping?.phone ? `'${String(shipping.phone).replace(/^'+/, '')}` : '';
  const items = Array.isArray(order?.items) ? order.items : (cartItems || []);
  const itemNames = items.map(item => String(item.name || '')).filter(Boolean);
  const orderData = order || {};

  await Promise.all([
    syncBfgProductsToSheet(),
    syncUserToSheet(user),
    postToSheet('Order Delivery', [
      {
        orderId: cleanOrderId,
        userId: String(user?.userId || user?.id || ''),
        userEmail: String(orderData.userEmail || user?.email || ''),
        recipientName: String(shipping?.recipientName || orderData.recipientName || user?.fullName || user?.name || ''),
        phone: phoneText,
        address: String(shipping?.address || orderData.address || user?.address || ''),
        carrier: String(shipping?.carrier || orderData.carrier?.name || orderData.carrier || ''),
        trackingNumber: String(shipping?.trackingNumber || orderData.trackingNumber || ''),
        paymentMethod: String(shipping?.paymentMethod || orderData.paymentMethod || ''),
        paymentStatus: String(orderData.paymentStatus || ''),
        shippingStatus: String(orderData.shippingStatus || 'placed'),
        shippedAt: String(orderData.shippedAt || ''),
        deliveredAt: String(orderData.deliveredAt || ''),
        subtotal: Number(orderData.subtotal || 0),
        shippingFee: Number(orderData.shippingFee || 0),
        total: Number(orderData.total || 0),
        items: itemNames.join('\n'),
        createdAt: String(orderData.createdAt || new Date().toISOString())
      }
    ])
  ]);
}