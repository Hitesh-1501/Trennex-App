package com.example.trennex.ui.home

import android.os.Bundle
import android.view.View
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.navigation.fragment.findNavController
import androidx.recyclerview.widget.GridLayoutManager
import com.example.trennex.R
import com.example.trennex.data.model.ProductResponse
import com.example.trennex.repository.marketing.MarketingRepository
import com.example.trennex.repository.product.ProductRepository
import com.example.trennex.ui.home.adapters.ProductAdapter
import com.example.trennex.ui.home.model.ProductModel
import kotlinx.coroutines.launch

class MarketingProductsFragment : Fragment(R.layout.fragment_marketing_products) {
    private val marketing = MarketingRepository()
    private val products = ProductRepository()
    private var cursor: String? = null
    private var loading = false
    private var loadedOnce = false
    private val visible = mutableListOf<ProductResponse>()
    private val prices = mutableMapOf<String, com.example.trennex.data.model.marketing.PublicCardPrice>()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        val type = requireArguments().getString("destinationType").orEmpty()
        val id = requireArguments().getString("destinationId").orEmpty()
        require(type in setOf("CATEGORY", "BRAND", "PROMOTION") &&
            Regex("[A-Za-z0-9_-]{1,128}").matches(id))
        view.findViewById<android.widget.TextView>(R.id.marketingTitle).text = when (type) {
            "PROMOTION" -> "Promotion products"
            "BRAND" -> "Brand products"
            else -> "Category products"
        }
        val list = view.findViewById<androidx.recyclerview.widget.RecyclerView>(R.id.marketingProducts)
        list.layoutManager = GridLayoutManager(requireContext(), 2)
        val more = view.findViewById<android.widget.Button>(R.id.marketingLoadMore)
        val status = view.findViewById<android.widget.TextView>(R.id.marketingStatus)
        fun render() {
            list.adapter = ProductAdapter(visible.map { product ->
                ProductModel(product.id, product.thumbnail, product.title, product.price,
                    product.catalogProductId?.let(prices::get)?.takeIf {
                        it.baseMinor == kotlin.math.round(product.price * 100).toLong()
                            && it.isCurrent()
                    })
            }) { product ->
                findNavController().navigate(
                    MarketingProductsFragmentDirections.actionMarketingProductsFragmentToProductDetailFragment(product.id))
            }
            more.isVisible = type == "PROMOTION" && cursor != null
            status.isVisible = visible.isEmpty()
            if (visible.isEmpty()) status.text = "No eligible products are available."
        }
        fun load() {
            if (loading || (loadedOnce && type == "PROMOTION" && cursor == null)) return
            loading = true
            status.isVisible = true
            status.text = "Loading products…"
            viewLifecycleOwner.lifecycleScope.launch {
                try {
                    if (type == "PROMOTION") {
                        val page = marketing.promotionProducts(id, cursor)
                        prices.putAll(page.prices.associateBy { it.productId })
                        visible += products.getActiveCatalogProductsByIds(page.productIds)
                        cursor = page.nextCursor
                    } else {
                        visible.clear()
                        visible += products.getMarketingProductsByTarget(type, id)
                    }
                    loadedOnce = true
                    render()
                } catch (error: Exception) {
                    status.isVisible = true
                    status.text = "Products unavailable. Tap Load more to retry."
                    more.isVisible = true
                } finally { loading = false }
            }
        }
        more.setOnClickListener { load() }
        load()
    }
}
