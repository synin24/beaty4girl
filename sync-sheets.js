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

async function postSheetRequest(payload) {
  const response = await fetch(BFG_EXEC_URL, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || `Google Sheets request failed (${response.status})`);
  }
  return result;
}

async function syncProductsFromSheet() {
  const response = await fetch(`${BFG_EXEC_URL}?sheet=Products`, { mode: 'cors' });
  const result = await response.json();
  if (!response.ok || !result?.ok || !Array.isArray(result.items)) {
    throw new Error(result?.error || 'Unable to load shared product stock');
  }

  const inventory = JSON.parse(localStorage.getItem('bfg_inventory_v1') || '{}');
  result.items.forEach(item => {
    const product = BFG_CATALOG.find(entry => entry.id === String(item.id));
    const stock = Number(item.stock);
    if (product && Number.isInteger(stock) && stock >= 0) {
      inventory[product.slug] = stock;
    }
  });
  localStorage.setItem('bfg_inventory_v1', JSON.stringify(inventory));
  window.dispatchEvent(new Event('bfg:inventory-updated'));
}

async function syncBfgProductsToSheet() {
  const rawInv = JSON.parse(localStorage.getItem('bfg_inventory_v1') || '{}');
  const items = BFG_CATALOG
    .map(p => ({
      id: p.id,
      slug: p.slug,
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
  const cleanOrderId = String(orderId || `ORD-${Date.now()}`);
  const phoneText = shipping?.phone ? `'${String(shipping.phone).replace(/^'+/, '')}` : '';
  const items = Array.isArray(order?.items) ? order.items : (cartItems || []);
  const itemNames = items.map(item => String(item.name || '')).filter(Boolean);
  const orderData = order || {};
  const products = (cartItems || []).map(item => {
    const product = BFG_CATALOG.find(entry =>
      entry.slug === item.productId || entry.id === item.productId || entry.name === item.name
    );
    if (!product) {
      throw new Error(`Unknown product in order: ${item.name || item.productId || 'unknown'}`);
    }
    return {
      id: product.id,
      quantity: Number(item.quantity)
    };
  });

  const result = await postSheetRequest({
    action: 'placeOrder',
    sheet: 'Order Delivery',
    order: {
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
      shippingStatus: 'placed',
      stockManaged: true,
      stockRestored: false,
      cancelled: false,
      shippedAt: '',
      deliveredAt: '',
      subtotal: Number(orderData.subtotal || 0),
      shippingFee: Number(orderData.shippingFee || 0),
      total: Number(orderData.total || 0),
      items: itemNames.join('\n'),
      createdAt: String(orderData.createdAt || new Date().toISOString())
    },
    products
  });

  if (!Array.isArray(result.products)) {
    throw new Error('Google Sheets did not return updated product stock');
  }
  const inventory = JSON.parse(localStorage.getItem('bfg_inventory_v1') || '{}');
  result.products.forEach(item => {
    const product = BFG_CATALOG.find(entry => entry.id === String(item.id));
    const stock = Number(item.stock);
    if (product && Number.isInteger(stock) && stock >= 0) {
      inventory[product.slug] = stock;
    }
  });
  localStorage.setItem('bfg_inventory_v1', JSON.stringify(inventory));
  return result;
}

async function cancelOrderAndRestoreStock(order) {
  const products = (order?.items || []).map(item => {
    const product = BFG_CATALOG.find(entry =>
      entry.slug === item.productId || entry.id === item.productId || entry.name === item.name
    );
    if (!product) {
      throw new Error(`Unknown product in cancelled order: ${item.name || item.productId || 'unknown'}`);
    }
    return {
      id: product.id,
      quantity: Number(item.quantity)
    };
  });
  const result = await postSheetRequest({
    action: 'cancelOrder',
    sheet: 'Order Delivery',
    orderId: String(order?.orderId || ''),
    products
  });
  if (!Array.isArray(result.products)) {
    throw new Error('Google Sheets did not return updated product stock');
  }
  const inventory = JSON.parse(localStorage.getItem('bfg_inventory_v1') || '{}');
  result.products.forEach(item => {
    const product = BFG_CATALOG.find(entry => entry.id === String(item.id));
    const stock = Number(item.stock);
    if (product && Number.isInteger(stock) && stock >= 0) {
      inventory[product.slug] = stock;
    }
  });
  localStorage.setItem('bfg_inventory_v1', JSON.stringify(inventory));
  return result;
}
