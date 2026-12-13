package com.example.trennex.ui.home.model

data class ProductModel(
    val id : Int,
    val image : String?,
    val name : String?,
    val price : Double,
    val publicPrice: com.example.trennex.data.model.marketing.PublicCardPrice? = null,
) {
    fun activePromotion() = publicPrice?.takeIf {
        it.isCurrent() && it.promotionDiscountMinor > 0 &&
            it.baseMinor == kotlin.math.round(price * 100).toLong()
    }
}
