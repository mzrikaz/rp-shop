# Changelog

## 0.31.0
- Checkout reached from a "Buy now" link no longer offers "Back to cart" (that cart is empty); themes can show "Back to product" instead.
- Payment add-ons can skip their scripts on an empty cart page (new filter rpshop_cart_count).
- Fixed: a "finish your order" link from a reminder email, opened in a browser with an empty cart (Cart mode), showed "Your cart is currently empty" instead of the saved products.
- US ZIP+4 codes (90210-1234) match ZIP rules written for the 5-digit ZIP, in tax rates and shipping zones.
- Importing tax rates skips rates that are already there, so importing an export again doesn't double the list.
- New Shop › Settings › Tax tab, as WooCommerce's: turn taxes on, say whether prices are entered with tax, choose which address tax follows (the customer's or the shop's), the tax class of shipping, and extra tax classes (Reduced rate, Zero rate...).
- Tax rates per class with country, state, ZIP / postcode and city rules, rate, name, priority, compound and shipping. Several rates apply at once (one per priority), so a state rate and a county or city rate add up, as US sales tax needs. Import and export rates as CSV in WooCommerce's format.
- Checkout, orders and emails show each tax by name (for example "CA State Tax" and "LA County Tax").
- Products get a Tax status (taxable, shipping only, none) and Tax class in the product editor.
- Shipping zones can now include states (for example "Alaska and Hawaii") and ZIP / postcode rules (exact, starts with 90*, or ranges 90210...90299). Zones with postcode rules moved from WooCommerce now work at checkout.
- Payment add-ons can read their own order's lines and the shop address (for card data such as Stripe's Level 3).
- RP Shop now hands the WooCommerce Stripe Gateway and WooCommerce PayHere names to RP Shop's own Stripe and PayHere add-ons (RustPress 0.1.39), so they own their old settings without the permission to read all site settings. Needs RustPress 0.1.39.

## 0.30.0
- My account › Payment methods (was "Saved card"): customers can add a payment method without buying, with the payment add-on's own secure form (for example Stripe: a card or a bank debit). Saved bank debits and other reusable methods show next to cards.
- When a payment add-on stops a second charge for the same purchase, the order page says "We already received your payment for this order, so you were not charged again." Add-ons also hear when a customer sees their order's thank-you page.

## 0.29.0
- Fraud reviews reported by a payment add-on (for example Stripe Radar) are shown on the order: a paid order goes On hold with a note and you are told; when the provider approves the payment it goes back to Processing (or Completed). If the review ends another way (refunded, refunded as fraud), the order stays on hold with a note for you to decide. A payment that arrives while a review is open goes On hold instead of Processing; stock is kept for it and you get the new-order email, but the customer's order email waits until the payment is approved.
- If a dispute is won while a fraud review is still open, the order stays on hold until the review is approved.
- When you change an order's status yourself, a dispute or review closing later no longer moves it back to an earlier status.
- Payment add-ons can show read-only status lines in their settings (Stripe shows its webhook and account status there).
- Payment add-ons can add their own buttons to the order screen, for example "Re-check payment with Stripe".

## 0.28.0
- Payment add-ons can now show express buttons (Apple Pay, Google Pay, Link) on product, cart and checkout pages. RP Shop works out the price, shipping and tax for the address the wallet gives and creates the order, with the same rules as the checkout. Express orders pay the full price (coupons are used through the normal checkout) and never create an account: signed-in customers' orders go to their account, others buy as guests when guest checkout is on.
- Themes that override the product, cart or checkout templates can place the buttons with `<div class="rps-express" data-rps-express="product" hidden></div>` (or cart, checkout).

## 0.27.0
- Disputes (chargebacks) reported by a payment add-on such as Stripe are now shown on the order: when a dispute opens, the order goes On hold with a note and you are told; if you win, it goes back to its earlier status; if you lose, it becomes Failed and can no longer be paid. Each step is noted on the order.

## 0.26.0
- Payment add-ons can now answer for their older payment method names. For example, orders a WooCommerce store took with "stripe_ideal" can be refunded through RP Shop Stripe Gateway from the order screen. These older names never show as extra choices at checkout.

## 0.25.4
- The Shop menu and its Orders item show a count bubble when paid orders are waiting to be processed (status Processing), as WooCommerce does. Shown to staff who manage orders.
- The "Shop sales" dashboard box starts with a "To process" card: the same count, marked "Needs attention" or "All done" (for staff who manage orders). The cards sit side by side and stack on narrow screens.

## 0.25.3
- The "Shop sales" dashboard box is now three cards with icons (Today, Last 7 days, Waiting for payment). Orders waiting for payment get a "Check these orders" label in the warning colour, or "None waiting" in green. It follows the admin colour scheme and dark mode, and stacks on phones.

## 0.25.2
- New dashboard box "Shop sales": sales today and in the last 7 days (after refunds, with the average order) and how many recent orders are waiting for payment, with buttons to Reports and Orders. Shown to people who can see Shop › Reports. It updates when orders are placed, change status or are refunded.

## 0.25.1
- Fixed: in Cart mode, a cart could keep its products after the order was paid (seen with Stripe card payments). The order received page now takes the paid order's products out of the cart if that had not happened yet, and the cart count in the menu follows. Your own thank-you page does the same.

## 0.25.0
- Refunds made in a payment provider's own dashboard (for example Stripe) are now recorded on the order when the payment add-on reports them: a refund entry, an order note, Refunded status when it covers the whole order, and the refund email. Each provider refund is recorded once, even when reported again.
- Refunds made from the order screen now keep the provider's refund ID, so the provider's later report of the same refund is not recorded twice.
- New action for add-ons when an order's status changes (for example, a card payment add-on can release a held payment when the order is cancelled).

## 0.24.10
- New screenshots, taken with the Brisk theme: checkout, shop, product page and My account.

## 0.24.9
- Every page gives themes `shop_urls`: the addresses of the Shop, Cart, Checkout and My account pages. Themes can show the cart and account links even when their own page settings are empty (as after importing a theme demo).

## 0.24.8
- Product cards give themes a second photo (the first gallery photo) and the photos' alt text, for example to show another view on hover. It loads with the other photos, so pages stay as fast.
- New AI tool set_product_images: an agent can set a product's main photo and gallery from the media library. It waits for the owner's approval.
- Product pages give themes the price in minor units (`price_minor`), the store's decimals (`price_decimals`) and thousands separator (`price_thousand_sep`), so a theme can show the total for the chosen quantity.
- Saving a product no longer loses its price and stock changes when the media library can't be read for the gallery; only the gallery stays as it was.
- Photos are accepted only when the media library says they are images.
- Price separators are written exactly as set, and Shop › Settings refuses a $ in them (it could garble every price shown).

## 0.24.7
- The checkout shows only what the customer is buying: the products in their cart, or the one product from a Buy now link. Before, a Buy now link in Cart mode listed every product in the shop at quantity 0.
- Each product shows in the order summary with its photo, name, option (for example the size), quantity and price. In Cart mode an "Edit cart" link goes back to the cart page, where quantities are changed. The summary then shows one Subtotal line instead of a line per product.
- If some products in the cart can't be bought right now, the checkout says they are not part of this order.
- A Buy now link for a product that is out of stock, or a product with options when none was chosen, now shows a short message with a link back to the product, instead of a list of all products.
- Themes can show these lines their own way (see README, Themes).

## 0.24.6
- Licence changed to GPL-2.0-or-later (0.24.5 and earlier were MIT).

## 0.24.5
- Fixed: My account › Addresses showed "This page is being rebuilt" instead of the address form. The check that hides old saved checkout copies now looks only at what is saved in the page, not at the shop's own forms.

## 0.24.4
- The sign-in, sign-out and lost-password screens show your site logo (Settings › General › Site logo). Without a logo they show the standard mark and site name, instead of an empty box.
- These screens now have a calm neutral look (dark button, system font) that themes can restyle with `--rps-login-*` CSS properties. The old store's red colours, font and picture are gone.

## 0.24.3
- The cart, checkout, My account, shop and product pages now use the full width of the theme's content area, whether the theme is full width or boxed, so they fit any theme. Short pieces stay easy to read: a message on its own, the sign-in form on its own, the two-step checkout and the order received page keep a narrower width.
- Themes can set a maximum width with the `--rps-max-width` CSS property (no maximum by default).

## 0.24.2
- Shop › Settings › Pages: choose the Shop, Cart, Checkout and My account pages (before, only the terms page could be chosen). Changes show at once. If the Checkout or My account page is not at /checkout/ or /my-account/, the tab shows a warning, because the shop's links use those addresses.
- Fresh install, as WooCommerce does: on activation (and once on the first admin page after this update) each page not chosen yet is set to an existing published page (by its shortcode, else its address), or created if there is none. Pages already chosen are never changed, no page is created twice, and once you save the Pages tab (None included) it never runs again. Each step is written to Tools › Logs.

## 0.24.1
- Fixed: on a site that never had WooCommerce, administrators did not see Shop › Coupons, Reports and Settings. Administrators now get the two shop permissions WooCommerce gives them (manage the shop, view reports), once, on the first admin page after the update.
- If one part of the shop fails to load, the rest still loads and the problem is written to Tools › Logs.

## 0.24.0
- Works on a fresh site with no WooCommerce data: RP Shop creates its own tables for order items, order stats, shipping zones and tax rates when it is turned on, so customers can order straight away. Until you add shipping zones in Shop › Settings › Shipping, every order ships free.
- Sites moved from WooCommerce keep using the WooCommerce tables exactly as before. A site uses one or the other, never both.
- If only some WooCommerce tables exist, orders and shipping changes are still refused, and Shop › Orders says which tables are missing.
- Order items and order stats are now saved together in one step.

## 0.23.8
- Sites that never had WooCommerce: the checkout no longer breaks. No shipping tables means no zones (every order ships free). If only some shipping tables exist, or taxes are on without the tax rates table, orders are refused rather than charged a wrong price or no tax.
- Without the WooCommerce order tables, customers are told the shop cannot take orders yet (no half-made orders or accounts); staff still see the form under a warning. Shop › Orders, Shop › Settings › Shipping and the status and shipping AI tools say which tables are missing instead of failing.

## 0.23.7
- Cart template gets subtotal_amount, item_count for themes (plus currency_decimals). Nothing existing changed.

## 0.23.6
- Clearer public description and README: requirements, installation, settings and FAQ. No change to how the shop works.

## 0.23.5
- Fixed an install check error. After a permalink change, shop links update within 10 minutes.

## 0.23.4
- Saved shop data (page addresses, category lists, payment choices, settings) now refreshes as soon as you change pages, categories, products, settings or payment plugins.

## 0.23.3
- Faster checkout and catalog pages: payment choices, the terms page and category lists are kept for a few minutes instead of read on every visit.
- If a payment method is turned off while a customer is checking out, the checkout shows the current choices instead of failing.

## 0.23.2
- Directory listing: new icon and screenshots of the shop, a product page and My account.

## 0.23.1
- Directory listing: README, licence file and checkout screenshot.

## 0.23.0
- Country and state lists are searchable: type a few letters to find one. Works with the keyboard and screen readers; without JavaScript they stay plain lists.

## 0.22.0
- Design refresh of cart, checkout and My account: tidier fields, payment and shipping choices as boxes, side-by-side layout on wide screens, clearer empty states.
- The checkout password fields show only when "Create an account" is ticked.

## 0.21.3
- Settings that did not save (buying mode and some internal settings) now save reliably.

## 0.21.2
- Fixed: the Buying mode setting said saved but did not change.

## 0.21.1
- The shop's default look follows the active theme's colours; no brand colour built in.

## 0.21.0
- Duplicate order: make a new order from an existing one in one click. Nothing is charged and no email is sent; pending orders show a payment link to send the customer.

## 0.20.0
- Order emails are editable: subject, heading, text, recipients, on or off, with a test send.
- New store emails: Cancelled order and Failed order.

## 0.19.0
- Shop › Customers: everyone who ordered, with order counts and total spent, search, sorting and CSV export.

## 0.18.0
- Shop › Reports: sales by day or month, by product, coupon and payment method, with CSV export.

## 0.17.3
- Fixed: shipping methods moved from WooCommerce were read with default prices. Checkout now uses the saved shipping settings.

## 0.17.1
- The site's AI agents can read and, with your approval, change shipping zones and methods.

## 0.17.0
- Shipping zones in Shop › Settings › Shipping: flat rate and free shipping (optionally above an order amount), with a choice for the customer.

## 0.16.3
- Product pages no longer repeat the short description when it matches the start of the description.

## 0.16.2
- Fixed setting product and option photos.

## 0.16.1
- The site's AI agents can create draft products and read product options. Publishing and deleting products wait for your approval.

## 0.16.0
- Products with options (size, colour...), each with its own price, stock and photo, in the shop, cart, checkout, orders and emails.

## 0.15.1
- Faster landing pages with a checkout form for signed-out visitors.
- An expired checkout form is sent again automatically instead of showing an error.

## 0.15.0
- Themes can restyle checkout, cart, My account and order pages by overriding their templates.

## 0.14.0
- Product reviews from verified buyers: star ratings, held for your approval, averages on product pages and cards.

## 0.13.0
- Cart mode: Add to cart, a cart page and an item count in the menu, as an alternative to Buy now.
- One-page checkout on /checkout/.

## 0.12.0
- Shop page, category and tag pages, product search, sorting, product gallery and related products.

## 0.11.4
- Coupon product rules in one clear table: any, only these, or never.

## 0.11.3
- Checkout line prices update as the quantity changes.

## 0.11.0
- Product editing, Shop › Coupons, refunds on the order screen with optional restocking, and scheduled sale prices.

## 0.10.0
- Coupons from add-ons and the checkout hooks that RP Shop Cart Recovery uses.

## 0.9.0 to 0.9.4
- Customer accounts: sign in, sign up (on My account or at checkout), orders, addresses, account details and optional email confirmation.
- State and province lists per country.
- Branded sign-in screens with the store logo.

## 0.8.0
- Hold on card: authorize at checkout, capture later from the order screen.

## 0.7.0
- Shop › Settings with General, Payments, Emails and Pages tabs.

## 0.6.0
- More reliable payment handling: duplicate and late payment notices are handled once, failed updates retried in the background.

## 0.5.0 to 0.5.2
- Own Orders screens: list, status filters, search, bulk status changes, order details and private notes.
- Order completed email. Payment messages kept on the order.

## 0.4.0
- Thank-you page after payment.

## 0.3.0 and 0.3.1
- Two-step checkout (Shipping, then Payment) with quantity buttons and a coupon field. Larger fields on phones.

## 0.2.0 and 0.2.1
- Product pages, checkout, coupons, shipping, tax, orders in WooCommerce's format, order emails.

## 0.1.0
- First version.
