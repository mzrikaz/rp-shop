// Names shared by the registry and the order code (no requires: safe from load cycles).
const ORDER_STATUSES = [
  ['wc-pending', 'Pending payment'],
  ['wc-processing', 'Processing'],
  ['wc-on-hold', 'On hold'],
  // Card payment held (authorized), not yet captured. Name as WooCommerce's PayHere plugin used it (wc-phauthorized),
  // so old and new data agree; any gateway with capture support uses it.
  ['wc-phauthorized', 'Payment authorized'],
  ['wc-completed', 'Completed'],
  ['wc-cancelled', 'Cancelled'],
  ['wc-refunded', 'Refunded'],
  ['wc-failed', 'Failed'],
  ['wc-checkout-draft', 'Checkout draft'],
];

const ADDRESS = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'phone'];

// Every meta key the shop writes on shop_order (WooCommerce legacy names).
const ORDER_META = [
  '_order_key', '_customer_user', '_payment_method', '_payment_method_title', '_customer_ip_address', '_customer_user_agent',
  '_created_via', '_order_currency', '_cart_discount', '_cart_discount_tax', '_order_shipping', '_order_shipping_tax', '_order_tax',
  '_order_total', '_prices_include_tax', '_billing_address_index', '_shipping_address_index', '_billing_email',
  '_transaction_id', '_paid_date', '_date_paid', '_completed_date', '_date_completed', '_recorded_coupon_usage_counts', '_order_stock_reduced', '_recorded_sales',
  // RP Shop's own: a gateway said "pending" (on hold until it settles); bank-offer discount applied (once).
  '_rps_awaiting_gateway', '_rps_gateway_discount', '_rps_last_failed',
  // 0.27.0: a lost dispute (chargeback): the order is never payable again (dispute.js).
  '_rps_dispute_lost',
  // 0.29.0: a fraud review open for the order's payment (review.js): a payment arriving goes On hold.
  '_rps_review_open',
  // 0.30.0: WooCommerce's cart hash (what was bought and the total), for add-ons' duplicate payment checks.
  '_cart_hash',
  // Where the order was placed: 'checkout' (the /checkout/ page) or 'embed' (a page embedding the form).
  '_rps_checkout_page',
  ...ADDRESS.map((k) => '_billing_' + k),
  ...ADDRESS.map((k) => '_shipping_' + k),
];

// shop_order_refund meta (WooCommerce's names), REST-registered so the refund post is created in one call.
// _rps_gateway_refund_id (0.25.0): the gateway's refund ID, so a refund reported again by webhook is not recorded twice.
const REFUND_META = ['_refund_amount', '_refund_reason', '_refunded_by', '_refunded_payment', '_order_total', '_order_currency', '_cart_discount', '_cart_discount_tax', '_order_shipping', '_order_shipping_tax', '_order_tax', '_prices_include_tax', '_rps_gateway_refund_id'];

module.exports = { ORDER_STATUSES, ADDRESS, ORDER_META, REFUND_META };
