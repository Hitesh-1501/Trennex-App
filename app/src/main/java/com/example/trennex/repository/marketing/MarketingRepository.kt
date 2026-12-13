package com.example.trennex.repository.marketing

import com.example.trennex.data.model.marketing.CheckoutQuote
import com.example.trennex.data.model.marketing.CouponPreview
import com.example.trennex.data.model.marketing.HomeMarketing
import com.example.trennex.data.model.marketing.MarketingResponseParser
import com.example.trennex.data.model.marketing.PromotionPage
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.tasks.await

class MarketingRepository(
    private val functions: FirebaseFunctions = FirebaseFunctions.getInstance("asia-south1"),
) {
    private suspend fun call(name: String, input: Map<String, Any> = emptyMap()): Any? =
        functions.getHttpsCallable(name).call(input).await().data

    suspend fun home(productIds: List<String> = emptyList()): HomeMarketing =
        MarketingResponseParser.home(call("getHomeMarketing", mapOf("productIds" to productIds)))

    suspend fun quote(cart: List<Map<String, Any>>): CheckoutQuote =
        MarketingResponseParser.quote(call("getCheckoutQuote", mapOf("cart" to cart)))

    suspend fun publicProductQuote(productId: String, variantId: String): CheckoutQuote =
        MarketingResponseParser.quote(call("getPublicCampaignQuote",
            mapOf("productId" to productId, "variantId" to variantId)))

    suspend fun validateCoupon(code: String, cart: List<Map<String, Any>>): CouponPreview =
        MarketingResponseParser.coupon(call("validateCoupon", mapOf("code" to code,
            "cart" to cart)))

    suspend fun promotionProducts(campaignId: String, cursor: String? = null): PromotionPage =
        MarketingResponseParser.promotionPage(call("listPromotionProducts",
            if (cursor == null) mapOf("limit" to 12, "campaignId" to campaignId)
            else mapOf("limit" to 12, "campaignId" to campaignId, "cursor" to cursor)))
}
