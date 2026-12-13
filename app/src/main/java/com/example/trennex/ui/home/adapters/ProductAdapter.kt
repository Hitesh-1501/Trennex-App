package com.example.trennex.ui.home.adapters

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.bumptech.glide.Glide
import com.example.trennex.databinding.ItemProductBinding
import com.example.trennex.ui.home.model.ProductModel
import com.example.trennex.utils.CurrencyFormator

class ProductAdapter(
    private val products: List<ProductModel>,
    private val onProductClick : (ProductModel) -> Unit
): RecyclerView.Adapter<ProductAdapter.ProductVieewHolder>(){
    override fun onCreateViewHolder(
        parent: ViewGroup,
        viewType: Int
    ): ProductVieewHolder {
       val binding = ItemProductBinding.inflate(LayoutInflater.from(parent.context),parent,false)
        return ProductVieewHolder(binding)
    }

    override fun onBindViewHolder(
        holder: ProductVieewHolder,
        position: Int
    ) {
        val item = products[position]
        Glide.with(holder.itemView.context)
            .load(item.image)
            .into(holder.binding.ivProduct)
        holder.binding.tvProductTitle.text = item.name
        val quote = item.activePromotion()
        holder.binding.tvProductPrice.text = CurrencyFormator.formatInr(
            quote?.effectiveMinor?.div(100.0) ?: item.price)
        holder.binding.tvCatalogPrice.visibility = if (quote == null) View.GONE else View.VISIBLE
        holder.binding.tvCampaignSaving.visibility = if (quote == null) View.GONE else View.VISIBLE
        if (quote != null) {
            holder.binding.tvCatalogPrice.text = "Catalog ${CurrencyFormator.formatInr(quote.baseMinor / 100.0)}"
            holder.binding.tvCampaignSaving.text = "Save ${CurrencyFormator.formatInr(quote.promotionDiscountMinor / 100.0)}"
            val remaining = quote.validUntilElapsedMs - System.nanoTime() / 1_000_000
            if (remaining > 0) holder.itemView.postDelayed({
                val current = holder.bindingAdapterPosition
                if (current != RecyclerView.NO_POSITION && products.getOrNull(current) == item) {
                    notifyItemChanged(current)
                }
            }, remaining)
        }

       holder.itemView.setOnClickListener {
           onProductClick(item)
       }
    }

    override fun getItemCount(): Int {
        return products.size
    }

    inner class ProductVieewHolder(val binding: ItemProductBinding): RecyclerView.ViewHolder(binding.root)

}
