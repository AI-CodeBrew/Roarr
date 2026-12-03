# Test Roarr on a live Shopify storefront

Use a **fresh development store with Dawn**. This tests Shopify’s actual Theme Editor and Online Store without changing a merchant’s theme. The most important check for rejection 5.1.2 is step 3: a newly added widget must be visible **both before saving in the editor and after saving on the storefront**, even with no Roarr data and the embed off.

## 1. Put the version you want to test on the store

- **Testing an installed release?** Confirm the updated admin frontend and Python backend are deployed and the Shopify app version containing the updated theme extension and discount Function is released. Install that version on the dev store and accept any requested scope updates. Skip the CLI instructions below.
- **Testing this checkout before release?** From the repository root, run the following. Substitute your dev store domain. If `dev` is already linked to a separate development app, skip `config link`.

  ```sh
  cd frontend
  shopify app config link --config dev
  shopify app dev --config dev --store your-dev-store.myshopify.com
  ```

  When linking, select a **separate development app**, not the App Store Roarr app. The checked-in `shopify.app.toml` and `shopify.app.roarr.toml` point to production. Run the updated Python backend and set `PYTHON_API_URL` for the dev frontend to its reachable address. Open the preview/install link printed by the CLI and keep the process running. A dev preview does not update the App Store version.

## 2. Prepare Dawn and one product

1. In Shopify Admin, open **Online Store → Themes**. Add Dawn if necessary and make it the current theme **on the dev store**.
2. Under **Products**, create an active product with two in-stock variants at different prices. Publish it to the **Online Store** sales channel. Open its storefront page once to confirm it is accessible.
3. Leave Roarr unconfigured: no generated pages, bundle, recommendations, or generated images. In the theme editor’s **App embeds** panel, leave **Roarr Theme Extension** off.

## 3. Reproduce the reviewer’s first visit (5.1.2)

1. Go to **Online Store → Themes → Customize** (or **Edit theme**). In the template picker choose **Products → Default product** and select the test product.
2. Under **Product information → Add block → Apps**, add **Before/After**, **FBT** (Frequently Bought Together), and **Roarr Bundler**. Before clicking Save, confirm the first shows a visible image fallback and the other two show readable empty states. None should require opening Roarr first.
3. Click **Save**. Open the same product using **View** in a separate tab, outside the editor. Enter the development storefront password if prompted. Reload. The same three widgets must be visible, not just editor outlines or blank gaps.
4. Repeat for the other blocks: Accordion, Bento Grid, Buy Now Button, Circular Feature Ring, Comparison Table, Delivery Estimator, FAQ, Four Blocks, Heading Subheading, Image with Text, Impact Stats, Loved by Everyone, and Product Details. You can test in batches. Also open the homepage, a collection, and the cart after enabling the embed in step 5: product-only blocks need not appear there, and those pages should have no Roarr errors.

## 4. Check editor reloads, mobile, and failure recovery

- Add **Delivery Estimator** twice, reorder a carousel, edit a block setting, select another block, and return. Then remove and re-add the carousel. Both estimator instances should work; each carousel click should advance only once, without reloading the browser.
- Check the saved product page at desktop width and at **375 px**. Scroll from header to footer and use the carousel, accordion, and buy controls. Look for clipped content, horizontal scrolling, or controls covering Dawn’s menu. Check the browser console for Liquid errors or uncaught Roarr JavaScript errors.
- With a configured FBT product, open browser DevTools on the storefront and temporarily block the cart-add request (`*/cart/add*`). Click its add button. Expect visible failure feedback, not a stuck spinner or a false success. Unblock the request, retry once, and verify only one addition in the cart.

## 5. Test setup from the app dashboard (5.1.3)

1. With the embed off, open **Roarr → Dashboard → Recheck**. It should not say **Enabled**.
2. Use Roarr’s embed setup button. It should open **App embeds** in the correct shop’s current theme. Turn on **Roarr Theme Extension**, click **Save**, return to Roarr, and click **Recheck**. Expect **Enabled**. Toggle it off and save once to verify the status also changes back.
3. In Roarr’s app-block list, click **Add** for a block not already installed. Expect the product template to open with the correct block selected. Save and verify the block appears on the storefront.
4. If testing generated content, prepare a product page in Roarr and follow its theme-editor link. Verify the block displays the intended product’s saved content. The merchant adds or positions blocks and saves; preparing content alone does not publish an entire homepage layout.

## 6. Check a configured bundle through checkout

1. Create an active quantity bundle for the test product in Roarr. Open its storefront page, choose a qualifying quantity, then switch to the other priced variant. Check that the displayed price and savings update.
2. Add it **once**. Verify the variant, quantity, and discount in the cart and at checkout. Use **Shopify Payments test mode** or the **Bogus Gateway** on the dev store; do not make a real charge.
3. Disable the bundle and start with an empty cart. Verify the old offer is no longer actionable and checkout no longer applies its discount.

## Before resubmitting

Release the exact build you tested, then **repeat steps 3 and 5 on a dev store using the released app, without a CLI preview**. This catches the case where local tests pass but reviewers still receive the old extension. Record the app version, product URL, and a short recording showing the widget before Save and on the storefront after Save. If either view is blank, do not resubmit yet.
