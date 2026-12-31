package com.example.trennex.ui.product

import android.content.res.ColorStateList
import android.os.Bundle
import android.util.Log
import androidx.fragment.app.Fragment
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.Toast
import androidx.core.os.bundleOf
import androidx.navigation.fragment.FragmentNavigatorExtras
import androidx.navigation.fragment.findNavController
import androidx.recyclerview.widget.LinearLayoutManager
import com.example.trennex.R
import com.example.trennex.analytics.AppAnalytics
import com.example.trennex.analytics.AnalyticsEvents
import com.example.trennex.analytics.AnalyticsNames
import com.example.trennex.ui.common.NetworkStatus
import com.example.trennex.databinding.FragmentProductDetailBinding
import com.example.trennex.ui.product.adapter.ColorVariantAdapter
import com.example.trennex.ui.product.adapter.ProductImageAdapter
import com.example.trennex.ui.product.adapter.ReviewAdapter
import com.example.trennex.ui.product.adapter.VariantAdapter
import com.example.trennex.ui.product.model.ProductColorModel
import com.example.trennex.ui.product.model.ReviewModel
import com.example.trennex.ui.product.model.VariantModel
import com.google.android.material.tabs.TabLayoutMediator
import com.google.android.material.transition.Hold
import androidx.core.content.ContextCompat
import androidx.core.view.isVisible
import androidx.fragment.app.activityViewModels
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.fragment.navArgs
import androidx.viewpager2.widget.ViewPager2
import com.example.trennex.data.model.ProductResponse
import com.example.trennex.data.model.ReviewResponse
import com.example.trennex.repository.product.PublicReviewMapper
import com.google.firebase.auth.FirebaseAuth
import com.example.trennex.utils.cart.CartStore
import com.example.trennex.ui.cart.model.CartItemModel
import com.example.trennex.ui.product.model.SpecDetailAdapter
import com.example.trennex.ui.product.model.SpecDetailItem
import com.example.trennex.utils.wishlist.WishListStore
import com.example.trennex.ui.wishlist.model.WishlistItemsModel
import com.example.trennex.utils.CurrencyFormator
import com.example.trennex.utils.DateUtils
import com.example.trennex.viewmodel.product.ProductDetailViewModel
import com.example.trennex.viewmodel.cart.CartViewModel
import com.example.trennex.databinding.BottomSheetSelectLocationBinding
import com.example.trennex.repository.user.AddressEntity
import com.example.trennex.ui.home.adapters.SaveAddressAdapter
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority
import com.google.android.libraries.places.api.model.Place
import com.google.android.libraries.places.widget.Autocomplete
import com.google.android.libraries.places.widget.model.AutocompleteActivityMode
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.IntentSender
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.location.Geocoder
import android.location.LocationManager
import android.widget.PopupWindow
import androidx.activity.result.contract.ActivityResultContracts
import java.util.Locale
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.combine
import kotlin.math.abs


class ProductDetailFragment : Fragment(R.layout.fragment_product_detail), WishListDialogBinding.WishlistActionListener, AddToCartSheet.AddToCartActionListener{
    private var _binding: FragmentProductDetailBinding? = null
    private val binding get()  = _binding!!
    private lateinit var imageAdapter: ProductImageAdapter
    private lateinit var colorAdapter: ColorVariantAdapter
    private lateinit var  variantAdapter : VariantAdapter
    private var currentImages:List<String> = emptyList()
    private var isSpecExpandable = false
    private var isReviewExpandable = false
    private var isWishlisted = false
    private var isCart = false
    private var isAddingToCart = false
    private var cartItems: List<CartItemModel> = emptyList()

    private val cartViewModel: CartViewModel by activityViewModels()
    private var bottomSheetBinding: BottomSheetSelectLocationBinding? = null
    private var locationBottomSheet: BottomSheetDialog? = null
    private lateinit var fusedLocationClient: FusedLocationProviderClient
    private lateinit var saveAddressAdapter: SaveAddressAdapter

    private val locationPermissionRequester = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ){ permissions->
       val granted = permissions[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
               permissions[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if(granted){
            promptEnableLocationServicesAndFetch()
        }else{
            Toast.makeText(requireContext(),"Location Permission Denied",Toast.LENGTH_SHORT).show()
        }
    }

    private val placesSearchLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ){result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val place = Autocomplete.getPlaceFromIntent(result.data!!)
            navigateToMapScreen(place)
        }
    }

    private var currentBannerPosition = 0
    private var selectedColor = ""
    private var selectedVariant = ""
    private var selectedColorPosition = 0
    private var selectedVariantPosition = 0
    private var bannerMediator: TabLayoutMediator? = null
    private var bannerPageCallback: ViewPager2.OnPageChangeCallback? = null


    private val viewModel : ProductDetailViewModel by viewModels()

    private val args: ProductDetailFragmentArgs by navArgs()

    private var baseTitle = ""
    private var baseDescription = ""
    private lateinit var reviewAdapter: ReviewAdapter
    private var publicReviews: List<ReviewResponse> = emptyList()
    private var reviewCursor: String? = null
    private var reviewHasMore = false
    private var reviewLoading = false
    private var reviewLoadFailed = false
    private var reviewExpanded = false
    private var reviewProductId: String? = null
    private lateinit var topFeaturesAdapter: SpecDetailAdapter

    private var currentVariants : List<VariantModel> = emptyList()
    private var currentColorOptions: List<ProductColorModel> = emptyList()



    private var cartProductId: Int = 0
    private var cartPrice: Double = 0.0
    private var cartMrp: Double = 0.0
    private var cartRating: Double = 0.0
    private var cartRatingCount: Int = 0
    private var cartReturnPolicy: String = ""
    private var cartDeliveryDetails: String = ""
    private var currentProduct: ProductResponse? = null
    private var lastTrackedProductId: Int? = null


    override fun onCreateView(
        inflater: LayoutInflater, container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View? {
        _binding = FragmentProductDetailBinding.inflate(layoutInflater)
        savedInstanceState?.let {
            currentBannerPosition = it.getInt("banner_position",0)
            selectedColor = it.getString("selected_color", "")
            selectedVariant = it.getString("selected_variant", "")
            selectedColorPosition = it.getInt("selected_color_position", 0)
            selectedVariantPosition = it.getInt("selected_variant_position", 0)
            lastTrackedProductId = it.getInt("last_tracked_product_id", 0).takeIf { id -> id != 0 }
        }

        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.addToCart.isEnabled = false
        binding.addToCart.alpha = 0.5f
        if (NetworkStatus.isOnline(requireContext())) binding.contentStatus.showLoading()
        else binding.contentStatus.showOffline { viewModel.fetchProductDetail(args.productId) }
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(requireContext())
        val id = args.productId
        viewModel.fetchProductDetail(id)
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                combine(viewModel.products, viewModel.isLoading, viewModel.error,
                    NetworkStatus.observe(requireContext())) { product, loading, error, online ->
                    ProductContentState(product, loading, error, online)
                }.collect { (product, loading, error, online) ->
                    when {
                        product != null -> binding.contentStatus.hide()
                        !online -> binding.contentStatus.showOffline {
                            viewModel.fetchProductDetail(args.productId)
                        }
                        loading -> binding.contentStatus.showLoading()
                        error != null -> binding.contentStatus.showError(
                            "Could not load this product. Please retry."
                        ) { viewModel.fetchProductDetail(args.productId) }
                        else -> binding.contentStatus.showEmpty("Product unavailable")
                    }
                }
            }
        }
        reviewAdapter = ReviewAdapter(emptyList())
        binding.rvReviews.isNestedScrollingEnabled = false
        binding.rvReviews.layoutManager = LinearLayoutManager(requireContext())
        binding.rvReviews.adapter = reviewAdapter

        topFeaturesAdapter = SpecDetailAdapter()
        binding.rvTopFeatures.layoutManager = LinearLayoutManager(requireContext())
        binding.rvTopFeatures.adapter = topFeaturesAdapter

        binding.tvChange.setOnClickListener {
            showLocationBottomSheet()
        }

        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED){
                cartViewModel.uiState.collect { state ->
                    state.selectedAddress?.let {
                        binding.tvAddress.text = it.displayAddress
                    } ?: run {
                        binding.tvAddress.text = "Select Delivery Address"
                    }
                    renderSaveAddresses(state.savedAddresses, state.selectedAddress)
                }
            }
        }


        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED){
                viewModel.products.collect { response ->
                    val product = response ?: return@collect
                    currentProduct = product
                    if (lastTrackedProductId != product.id) {
                        lastTrackedProductId = product.id
                        AppAnalytics.get().track(AnalyticsEvents.commerce(AnalyticsNames.VIEW_ITEM,
                            listOf(AnalyticsEvents.item(product,
                                product.catalogVariants.getOrNull(selectedVariantPosition)?.id))))
                    }
                    val price = product.price
                    val discount = product.discountPercentage
                    val mrp = price / (1.0 - discount / 100.0)
                    cartProductId = product.id
                    cartPrice = price
                    cartMrp = mrp
                    cartReturnPolicy = product.returnPolicy
                    cartDeliveryDetails = product.shippingInformation
                    baseTitle = product.title
                    baseDescription = product.description
                    binding.tvTitle.text = product.title
                    binding.tvPrice.text = CurrencyFormator.formatInr(price)
                    binding.tvMrp.text = CurrencyFormator.formatInr(mrp)
                    binding.tvDescription.text = product.description
                    binding.tvMrp.paintFlags =
                        binding.tvMrp.paintFlags or android.graphics.Paint.STRIKE_THRU_TEXT_FLAG
                    val imageList = product.images
                    currentImages = imageList
                    imageAdapter.updateImages(imageList)
                    binding.productBanners.setCurrentItem(0,false)
                    binding.tvDelivery.text = DateUtils.getDeliveryDateString(product.shippingInformation)
                    binding.tvPriceDetails.text = CurrencyFormator.formatInr(product.price)
                    binding.tvManufacture.text = product.warrantyInformation
                    binding.tvReturnPolicy.text = product.returnPolicy
                    attachBannerDots()
                    updateMainTitle()
                    bindTopFeatures(product)
                    setUpReviews(product)
                    configureVariantAndColorData(product,mrp)
                    setupColorVariants()
                    setUpVariants()
                    updateSelectedCatalogVariant()
                    binding.addToCart.isEnabled = !isAddingToCart
                    binding.addToCart.alpha = if (isAddingToCart) 0.5f else 1f
                }
            }
        }
        setupImageBanner()
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                viewModel.priceQuote.collect { quote ->
                    val line = quote?.lines?.singleOrNull()
                    val valid = quote != null && quote.validUntil.isAfter(java.time.Instant.now())
                    if (valid && line != null && line.promotionDiscountMinor > 0) {
                        binding.tvPrice.text = CurrencyFormator.formatInr(
                            line.effectiveLineTotalMinor / 100.0)
                        binding.tvPromotionPrice.text = buildString {
                            append(line.campaignLabel ?: "Promotion")
                            append(" · Save ")
                            append(CurrencyFormator.formatInr(line.promotionDiscountMinor / 100.0))
                            line.campaignEndAt?.let { append(" · Ends ${it}") }
                        }
                        binding.tvPromotionPrice.visibility = View.VISIBLE
                    } else {
                        binding.tvPromotionPrice.visibility = View.GONE
                        binding.tvPrice.text = CurrencyFormator.formatInr(cartPrice)
                    }
                }
            }
        }
        binding.productBanners.offscreenPageLimit = 1
        binding.productBanners.setPageTransformer { page , position ->
            page.alpha = 0.5f +(1- abs(position))
        }

        setupwishList()
        observeWishlistState()
        setUpCart()
        observeCartState()
        binding.btnShowMoreSpecs.setOnClickListener {
            val direction = ProductDetailFragmentDirections.actionProductDetailFragmentToProductSpecFragment(productId = args.productId)
            findNavController().navigate(direction)
        }

        binding.specheader.setOnClickListener {
            isSpecExpandable = !isSpecExpandable
            binding.specContent.visibility = if(isSpecExpandable) View.VISIBLE else View.GONE
            binding.imgSpecArrow.animate()
                .rotation(if (isSpecExpandable) 180f else 0f)
                .setDuration(200)
                .start()
        }

        binding.reviewheader.setOnClickListener {
            isReviewExpandable = !isReviewExpandable
            binding.reviewContent.visibility = if(isReviewExpandable) View.VISIBLE else View.GONE
            binding.imgReviewArrow.animate()
                .rotation(if (isReviewExpandable) 180f else 0f)
                .setDuration(200)
                .start()
        }

        bannerPageCallback = object: ViewPager2.OnPageChangeCallback(){
                override fun onPageSelected(position: Int) {
                    super.onPageSelected(position)
                    currentBannerPosition = position
                }
            }
        binding.productBanners.registerOnPageChangeCallback(bannerPageCallback!!)

        findNavController().currentBackStackEntry
            ?.savedStateHandle
            ?.getLiveData<Int>("selected_position")
            ?.observe(viewLifecycleOwner){position ->
                currentBannerPosition = position
                binding.productBanners.post {
                    binding.productBanners.setCurrentItem(position,false)
                }
            }

        findNavController().currentBackStackEntry
            ?.savedStateHandle
            ?.getLiveData<String>("selected_color")
            ?.observe(viewLifecycleOwner){color ->
                selectedColor = color.orEmpty()
                updateMainTitle()
                colorAdapter.setSelectedColorPosition(selectedColorPosition)
                binding.tvSelectedColor.text = color
            }

        findNavController().currentBackStackEntry
            ?.savedStateHandle
            ?.getLiveData<Int>("selected_color_position")
            ?.observe(viewLifecycleOwner){position ->
                selectedColorPosition = position
                colorAdapter.setSelectedColorPosition(selectedColorPosition)
            }

        findNavController().currentBackStackEntry
            ?.savedStateHandle
            ?.getLiveData<Int>("selected_variant_position")
            ?.observe(viewLifecycleOwner){variantPosition ->
                selectedVariantPosition = variantPosition
                variantAdapter.setSelectedVariantPosition(selectedVariantPosition)
                val currentVariant = currentVariants.getOrNull(variantPosition)
                currentVariant?.let {
                    selectedVariant = it.variant
                    binding.tvVariant.text = it.variant
                    binding.tvPrice.text = it.Price
                    binding.tvMrp.text = it.mrpPrice
                }
                updateSelectedCatalogVariant()
                updateMainTitle()
            }

        binding.tvMrp.paintFlags = binding.tvMrp.paintFlags or android.graphics.Paint.STRIKE_THRU_TEXT_FLAG
    }

    private fun setupwishList(){
        binding.wishlist.setOnClickListener {
            val product = currentProduct
            if(product == null){
                Toast.makeText(requireContext(), "Product details not loaded yet", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if(!isWishlisted){
                WishListStore.addOrUpdate(
                    WishlistItemsModel(
                        id = product.id,
                        imageUrl = product.thumbnail,
                        title = product.title,
                        description = product.description,
                        mrp = cartMrp,
                        price = product.price,
                        rating = cartRating,
                        ratingCount = cartRatingCount,
                        returnPolicy = cartReturnPolicy,
                        deliveryDetails = cartDeliveryDetails
                    )
                )
                isWishlisted = true
                binding.wishlist.setImageResource(R.drawable.wishlist_filled)
                Toast.makeText(requireContext(),"Added to Wishlist", Toast.LENGTH_SHORT).show()
            }else{
                val location = IntArray(2)
                binding.wishlist.getLocationOnScreen(location)
                val dialog = WishListDialogBinding.newInstance(
                    location[0],
                    location[1],
                    currentImages.firstOrNull()
                )
                dialog.listener = this
                dialog.show(parentFragmentManager,"wishlist_dialog")
            }
        }
    }

    override fun removeFromWishlist() {
        currentProduct?.let {
            WishListStore.removeItem(it.id)
        }
        isWishlisted = false
        binding.wishlist.setImageResource(R.drawable.wishlist_product)
        Toast.makeText(requireContext(), "Removed from Wishlist", Toast.LENGTH_SHORT).show()
    }

    override fun goToWishlist() {
        findNavController().navigate(R.id.action_productDetailFragment_to_wishlistFragment)
    }

    private fun observeWishlistState(){
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED){
                WishListStore.items.collect {items->
                    isWishlisted = items.any{it.id == args.productId}
                    binding.wishlist.setImageResource(
                        if(isWishlisted) R.drawable.wishlist_filled else R.drawable.wishlist_product
                    )
                }
            }
        }
    }

    private fun setupImageBanner() {
        currentImages = emptyList()
        imageAdapter = ProductImageAdapter(currentImages) { clickedImg, _ ->
            openFullScreen(clickedImg, currentBannerPosition, currentImages)
        }
        binding.productBanners.adapter = imageAdapter
        binding.productBanners.setCurrentItem(currentBannerPosition,false)

        attachBannerDots()
    }
    private fun attachBannerDots(){
        bannerMediator?.detach()
        bannerMediator = TabLayoutMediator(binding.bannerIndicator, binding.productBanners) { tab, position -> }
        bannerMediator?.attach()
        for(i in 0 until binding.bannerIndicator.tabCount){
            val tab = binding.bannerIndicator.getTabAt(i)
            tab?.customView =
                layoutInflater.inflate(R.layout.product_banner_dot, binding.bannerIndicator, false)
        }
    }

    private fun setupColorVariants(){
        colorAdapter = ColorVariantAdapter(colorVariantList = currentColorOptions,{
            binding.tvSelectedColor.text = it }, {selected ,position->
            selectedColor = selected.modelName
            selectedColorPosition = position
            currentProduct?.catalogVariants?.indexOfFirst { it.color == selectedColor }
                ?.takeIf { it >= 0 }?.let { selectedVariantPosition = it }
            updateSelectedCatalogVariant()
            if (::variantAdapter.isInitialized) variantAdapter.setSelectedVariantPosition(selectedVariantPosition)
            updateMainTitle()

        })
        binding.rvColorVariants.apply {
            layoutManager = LinearLayoutManager(requireContext(), LinearLayoutManager.HORIZONTAL,false)
            adapter = colorAdapter
        }
        if(currentColorOptions.isNotEmpty()){
            colorAdapter.setSelectedColorPosition(selectedColorPosition)
        }
    }

    private fun openFullScreen(imageView: ImageView, position : Int,images: List<String>){
        exitTransition = Hold().apply {
            duration = 300L
        }
        reenterTransition = Hold().apply {
            duration = 300L
        }

        val extras = FragmentNavigatorExtras(
            imageView to "product_image"
        )
        val bundle = bundleOf(
            "start_position" to position,
            "images" to images.toTypedArray(),
            "selected_color" to selectedColor,
            "selected_color_position" to selectedColorPosition,
            "selected_variant_pos" to selectedVariantPosition
        )
        findNavController()
            .navigate(R.id.action_productDetailFragment_to_imagePreviewFragment,
                bundle,
                null,
                extras)
    }
    private fun setUpReviews(product : ProductResponse){
        publicReviews = product.reviews.distinctBy { it.id.ifBlank { "legacy:${it.hashCode()}" } }
        reviewCursor = product.reviewPageCursor
        reviewHasMore = product.reviewHasMore
        reviewLoading = false
        reviewLoadFailed = false
        reviewExpanded = false
        reviewProductId = product.catalogProductId
        val reviewsList = publicReviews.map {
            ReviewModel(
                it.rating.toFloat(),
                it.date,
                it.comment,
                it.reviewerName
            )
        }
        Log.d("REVIEW_CHECK", "Reviews size: ${product.reviews.size}")
        val verifiedOnly = product.verifiedRatingCount > 0
        val ratingCount = product.verifiedRatingCount.takeIf { it > 0 }
            ?: product.ratingCount.takeIf { it > 0 } ?: reviewsList.size
        binding.tvRatings.text = if (verifiedOnly) "$ratingCount Verified Ratings"
            else "$ratingCount Ratings"
        binding.tvReviews.text = "| ${reviewsList.size}${if (reviewHasMore) "+" else ""} Reviews"
        val averageRatings = if (product.verifiedRatingCount > 0) {
            product.verifiedRatingAverage
        } else if (product.ratingAverage in 0.1..5.0) {
            product.ratingAverage
        } else if(reviewsList.isNotEmpty()){
            reviewsList.map { it.rating }.average()
        }else 0.0
        binding.totalRatings.text = String.format("%.1f", averageRatings)
        cartRating = averageRatings
        cartRatingCount = ratingCount
        renderReviewPage()
        binding.tvViewAll.setOnClickListener {
            if (reviewLoading) return@setOnClickListener
            when {
                !reviewExpanded -> {
                    reviewExpanded = true
                    renderReviewPage()
                }
                reviewHasMore -> loadNextReviewPage()
                else -> {
                    reviewExpanded = false
                    renderReviewPage()
                }
            }
        }
        val backgroundColor = when{
            averageRatings >= 4.0 -> ContextCompat.getColor(requireContext(), R.color.rating_high)
            averageRatings >= 3.0 -> ContextCompat.getColor(requireContext(), R.color.rating_medium)
            else -> ContextCompat.getColor(requireContext(), R.color.rating_low)
        }
        binding.llReview.backgroundTintList = ColorStateList.valueOf(backgroundColor)
        binding.totalRatings.backgroundTintList = ColorStateList.valueOf(backgroundColor)
        binding.averageRatings.text = String.format("%.1f", averageRatings)
        binding.ratings.text = if (verifiedOnly) "| $ratingCount verified"
            else "| $ratingCount"
    }
    private fun renderReviewPage() {
        val rows = (if (reviewExpanded) publicReviews else publicReviews.take(4)).map {
            ReviewModel(it.rating.toFloat(), it.date, it.comment, it.reviewerName)
        }
        reviewAdapter.updateList(rows)
        binding.tvReviews.text = "| ${publicReviews.size}${if (reviewHasMore) "+" else ""} Reviews"
        binding.tvViewAll.visibility = if (publicReviews.size > 4 || reviewHasMore) View.VISIBLE else View.GONE
        binding.tvViewAll.text = when {
            reviewLoading -> "Loading reviews…"
            reviewLoadFailed && reviewExpanded -> "Retry loading reviews"
            reviewExpanded && reviewHasMore -> "Load more reviews"
            reviewExpanded -> getString(R.string.show_less)
            else -> getString(R.string.show_more_reviews_format, (publicReviews.size - 4).coerceAtLeast(0))
        }
    }
    private fun loadNextReviewPage() {
        val productId = reviewProductId ?: return
        val cursor = reviewCursor ?: return
        val actor = FirebaseAuth.getInstance().currentUser?.uid
        reviewLoading = true
        reviewLoadFailed = false
        renderReviewPage()
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                val page = viewModel.loadPublicReviewPage(productId, cursor)
                if (_binding == null || reviewProductId != productId || reviewCursor != cursor
                    || FirebaseAuth.getInstance().currentUser?.uid != actor) return@launch
                publicReviews = PublicReviewMapper.appendDistinct(publicReviews, page.reviews)
                reviewCursor = page.cursor
                reviewHasMore = page.hasMore
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (_binding != null && reviewProductId == productId && reviewCursor == cursor
                    && FirebaseAuth.getInstance().currentUser?.uid == actor) reviewLoadFailed = true
            } finally {
                if (_binding != null && reviewProductId == productId) {
                    reviewLoading = false
                    renderReviewPage()
                }
            }
        }
    }

    private fun setUpCart(){
        binding.addToCart.setOnClickListener {
            if (isAddingToCart || currentProduct == null) return@setOnClickListener
            updateSelectedCatalogVariant()
            if (currentProduct?.catalogProductId != null &&
                currentProduct?.catalogVariants?.getOrNull(selectedVariantPosition) == null) {
                Toast.makeText(requireContext(), "This option is unavailable", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if(!isCart) {
                val item = CartItemModel(
                        id = cartProductId,
                        title = baseTitle,
                        description = baseDescription,
                        mrp = cartMrp,
                        price = cartPrice,
                        rating = cartRating,
                        ratingCount = cartRatingCount,
                        returnPolicy = cartReturnPolicy,
                        deliveryDetails = cartDeliveryDetails,
                        imageUrl = currentImages.firstOrNull(),
                        quantity = 1,
                        isSelected = true,
                        productId = currentProduct?.catalogProductId,
                        variantId = currentProduct?.catalogVariants?.getOrNull(selectedVariantPosition)?.id,
                        variantName = currentProduct?.catalogVariants?.getOrNull(selectedVariantPosition)?.name,
                    )
                isAddingToCart = true
                binding.addToCart.isEnabled = false
                binding.addToCart.alpha = 0.5f
                viewLifecycleOwner.lifecycleScope.launch {
                    try {
                        CartStore.addItemAndAwait(item)
                        if (_binding == null || !isAdded) return@launch
                        isCart = item.id == args.productId &&
                            (item.variantId == null ||
                                item.variantId == currentProduct?.catalogVariants?.getOrNull(selectedVariantPosition)?.id)
                        updateCartIcon()
                        if (parentFragmentManager.findFragmentByTag("add_to_cart_sheet") == null) {
                            val addToCartSheet = AddToCartSheet.newInstance(
                                imageUrl = item.imageUrl,
                                productTitle = item.title
                            )
                            addToCartSheet.listener = this@ProductDetailFragment
                            addToCartSheet.show(parentFragmentManager, "add_to_cart_sheet")
                        }
                        Toast.makeText(requireContext(), "Added to cart", Toast.LENGTH_SHORT).show()
                    } catch (error: Exception) {
                        if (_binding != null && isAdded) {
                            Toast.makeText(requireContext(), "Could not add to cart. Try again.", Toast.LENGTH_SHORT).show()
                        }
                    } finally {
                        isAddingToCart = false
                        if (_binding != null) {
                            binding.addToCart.isEnabled = currentProduct != null
                            binding.addToCart.alpha = 1f
                        }
                    }
                }
            }else{
                findNavController().navigate(R.id.action_productDetailFragment_to_cartFragment)
            }
        }
    }
    override fun gotoCart() {
        findNavController().navigate(R.id.action_productDetailFragment_to_cartFragment)
    }

    private fun observeCartState(){
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED){
                CartStore.items.collect {items->
                    cartItems = items
                    updateSelectedCatalogVariant()
                    updateCartIcon()
                }
            }
        }
    }

    private fun updateCartIcon(){
        binding.addToCart.setImageResource(
            if(isCart) R.drawable.cart_filled else R.drawable.cart
        )
    }

    private fun setUpVariants(){
        variantAdapter = VariantAdapter(variants = currentVariants,{
            selectedVariant = it
            binding.tvVariant.text = it
            updateMainTitle()
        },{ variant , position ->
            binding.tvVariant.text = variant.variant
            selectedVariant = variant.variant
            selectedVariantPosition = position
            binding.tvPrice.text = variant.Price
            binding.tvMrp.text = variant.mrpPrice
            updateSelectedCatalogVariant()
        })
        binding.rvVariants.apply {
            layoutManager = LinearLayoutManager(requireContext(), LinearLayoutManager.HORIZONTAL,false)
            adapter = variantAdapter
        }
        if(currentVariants.isNotEmpty()){
            variantAdapter.setSelectedVariantPosition(selectedVariantPosition)
        }

    }

    private fun updateSelectedCatalogVariant() {
        val product = currentProduct
        val option = product?.catalogVariants?.getOrNull(selectedVariantPosition)
        if (option != null) {
            product.catalogProductId?.let { viewModel.fetchPriceQuote(it, option.id) }
            cartPrice = option.price
            cartMrp = option.mrp
            binding.tvPrice.text = CurrencyFormator.formatInr(option.price)
            binding.tvMrp.text = CurrencyFormator.formatInr(option.mrp)
            binding.tvPriceDetails.text = CurrencyFormator.formatInr(option.price)
            selectedVariant = option.name
            option.color?.let { color ->
                selectedColor = color
                selectedColorPosition = currentColorOptions.indexOfFirst { it.modelName == color }
                    .coerceAtLeast(0)
                binding.tvSelectedColor.text = color
                if (::colorAdapter.isInitialized) colorAdapter.setSelectedColorPosition(selectedColorPosition)
            }
        }
        isCart = cartItems.any { it.id == args.productId &&
            (option == null || it.variantId == option.id) }
        updateCartIcon()
    }

    private fun updateMainTitle(){
        val selectedInfo = listOfNotNull(
            selectedColor.takeIf { it.isNotBlank() && !selectedVariant.contains(it, ignoreCase = true) },
            selectedVariant.takeIf { it.isNotBlank() }
        )
        val description = if(selectedInfo.isEmpty()){
            baseDescription
        }else{
            "$baseDescription (${selectedInfo.joinToString(", ")})"
        }
        binding.tvDescription.text = description
        binding.tvTitle.text = baseTitle
    }


    private fun configureVariantAndColorData(product: ProductResponse, mrp: Double){
        currentColorOptions = product.colors.orEmpty()
            .distinct()
            .mapIndexed { index , colorName ->
                ProductColorModel(
                    id = index+1,
                    imageUrl = product.thumbnail,
                    modelName = colorName
                )
            }
        currentVariants = product.variants.orEmpty()
            .distinct()
            .mapIndexed { index, variantName ->
                VariantModel(
                    id = index + 1,
                    variant = variantName,
                    Price = CurrencyFormator.formatInr(product.catalogVariants.orEmpty().getOrNull(index)?.price ?: product.price),
                    mrpPrice = CurrencyFormator.formatInr(product.catalogVariants.orEmpty().getOrNull(index)?.mrp ?: mrp)
                )
            }
        val hasColors = currentColorOptions.isNotEmpty()
        val hasVariants = currentVariants.isNotEmpty()
        binding.layoutColorSection.visibility = if(hasColors) View.VISIBLE else View.GONE
        binding.rvColorVariants.visibility = if(hasColors) View.VISIBLE else View.GONE
        binding.layoutVariantSection.visibility = if (hasVariants) View.VISIBLE else View.GONE
        binding.rvVariants.visibility = if (hasVariants) View.VISIBLE else View.GONE
        binding.layoutVaiants.visibility = if(hasColors || hasVariants) View.VISIBLE else View.GONE

        if(hasColors){
            selectedColorPosition = selectedColorPosition.coerceIn(0,currentColorOptions.lastIndex)
            selectedColor =  selectedColor.ifBlank { currentColorOptions[selectedColorPosition].modelName }
            binding.tvSelectedColor.text = selectedColor
        }else{
            selectedColor = ""
        }
        if (hasVariants) {
            selectedVariantPosition = selectedVariantPosition.coerceIn(0, currentVariants.lastIndex)
            val selectedVariantModel = currentVariants[selectedVariantPosition]
            selectedVariant = selectedVariant.ifBlank { selectedVariantModel.variant }
            binding.tvVariant.text = selectedVariantModel.variant
            binding.tvPrice.text = selectedVariantModel.Price
            binding.tvMrp.text = selectedVariantModel.mrpPrice
            updateSelectedCatalogVariant()
        } else {
            selectedVariant = ""
            selectedVariantPosition = 0
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("banner_position", currentBannerPosition)
        outState.putString("selected_color", selectedColor)
        outState.putString("selected_variant", selectedVariant)
        outState.putInt("selected_color_position", selectedColorPosition)
        outState.putInt("selected_variant_position", selectedVariantPosition)
        lastTrackedProductId?.let { outState.putInt("last_tracked_product_id", it) }
    }

    private fun bindTopFeatures(product: ProductResponse){
        val dimensions = product.dimensions
        val dimensionValue = listOfNotNull(
            dimensions?.width?.let { "W: $it" },
            dimensions?.height?.let { "H: $it" },
            dimensions?.depth?.let { "D: $it" }
        ).joinToString(" | ")
        val topFeatures = listOf(
            SpecDetailItem("Brand",product.brand.orEmpty()),
            SpecDetailItem("Dimensions",dimensionValue),
            SpecDetailItem("Category", product.category.orEmpty()),
            SpecDetailItem("Shipping", DateUtils.getDeliveryDateString(product.shippingInformation)),
            SpecDetailItem("Warranty", product.warrantyInformation),
            SpecDetailItem("Price", CurrencyFormator.formatInr(product.price))
        ).filter {
            it.value.isNotBlank()
        }
        topFeaturesAdapter.submitList(topFeatures.take(5))
    }

    private fun showLocationBottomSheet(){
        locationBottomSheet = BottomSheetDialog(requireContext())
        val sheet = locationBottomSheet!!
        val sheetBinding = BottomSheetSelectLocationBinding.inflate(layoutInflater)
        bottomSheetBinding = sheetBinding
        sheet.setContentView(sheetBinding.root)
        sheetBinding.closeBtn.setOnClickListener {
            sheet.dismiss()
        }
        sheetBinding.currentLocationRow.setOnClickListener {
            requestLocationPermissionAndFetch()
        }
        sheetBinding.locationSearchInput.apply {
            isFocusable = false
            isCursorVisible = false
            keyListener = null
            setOnClickListener { openPlaceSearch() }
        }
        sheetBinding.addNewAddress.setOnClickListener {
            sheet.dismiss()
            findNavController().navigate(R.id.action_productDetailFragment_to_addNewAddressFragment)
        }
        saveAddressAdapter = SaveAddressAdapter(
           onItemClick = { item -> selectSaveAddress(item) },
           onMoreClick = { anchor, item -> showAddressMenu(anchor, item) }
        )
        sheetBinding.savedAddressRv.adapter =  saveAddressAdapter
        sheetBinding.savedAddressRv.layoutManager = LinearLayoutManager(requireContext())
        
        val state = cartViewModel.uiState.value
        renderSaveAddresses(state.savedAddresses, state.selectedAddress)
        
        sheet.show()
        val bottomSheet = sheet.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)
        bottomSheet?.let {
            val behavior = BottomSheetBehavior.from(it)
            val targetHeight = (resources.displayMetrics.heightPixels * 0.82f).toInt()
            it.layoutParams.height = targetHeight
            behavior.peekHeight = targetHeight
            behavior.state = BottomSheetBehavior.STATE_EXPANDED
            behavior.skipCollapsed = true
        }
    }

    private fun openPlaceSearch(){
        val fields = listOf(Place.Field.ID, Place.Field.NAME, Place.Field.ADDRESS, Place.Field.LAT_LNG)
        val intent = Autocomplete.IntentBuilder(AutocompleteActivityMode.FULLSCREEN, fields).build(requireContext())
        placesSearchLauncher.launch(intent)
    }

    private fun navigateToMapScreen(place: Place){
        val action = ProductDetailFragmentDirections.actionProductDetailFragmentToAddNewAddressFragment(
                latitude = place.latLng?.latitude?.toString() ?: "",
                longitude = place.latLng?.longitude?.toString() ?: "",
                address = place.address ?: "",
                placeName = place.name ?: "",
                openedFromSearch = true
            )
        findNavController().navigate(action)
    }

    private fun renderSaveAddresses(addresses: List<AddressEntity>, selected: AddressEntity?){
        val sheetBinding = bottomSheetBinding
        if(sheetBinding != null){
            val hasSavedAddress = addresses.isNotEmpty()
            sheetBinding.savedAddressRv.isVisible = hasSavedAddress
            sheetBinding.emptyAddressView.root.isVisible = !hasSavedAddress
        }

        if (this::saveAddressAdapter.isInitialized) {
            val items = addresses.map { 
                SaveAddressAdapter.SavedAddressItem(
                    id = it.id,
                    userName = it.userName,
                    flatNo = it.flatNo,
                    address = it.address,
                    mobile = it.mobile,
                    latitude = it.latitude,
                    longitude = it.longitude,
                    placeName = it.placeName,
                    addressType = it.addressType
                )
            }
            saveAddressAdapter.submitData(items, selected?.id)
        }
    }

    private fun showAddressMenu(anchor: View, item: SaveAddressAdapter.SavedAddressItem){
        val popupView = LayoutInflater.from(requireContext()).inflate(R.layout.item_popup_menu,null)
        val popupWindow = PopupWindow(popupView, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, true)

        popupView.findViewById<View>(R.id.actionEdit).setOnClickListener {
            val action = ProductDetailFragmentDirections.actionProductDetailFragmentToAddNewAddressFragment(
                    latitude = item.latitude.toString(),
                    longitude = item.longitude.toString(),
                    address = item.address,
                    placeName = item.placeName,
                    openedFromSearch = true,
                    isEditMode = true,
                    addressId = item.id,
                    flatNo = item.flatNo,
                    mobile = item.mobile,
                    addressType = item.addressType
                )
            popupWindow.dismiss()
            locationBottomSheet?.dismiss()
            findNavController().navigate(action)
        }

        popupView.findViewById<View>(R.id.actionDelete).setOnClickListener {
            val entity = cartViewModel.uiState.value.savedAddresses.find { it.id == item.id }
            if (entity != null) cartViewModel.deleteAddress(entity)
            popupWindow.dismiss()
        }
        popupWindow.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        popupWindow.elevation = 12f
        popupWindow.isOutsideTouchable = true
        popupWindow.showAsDropDown(anchor, -anchor.width / 2 , 8)
    }

    private fun hasLocationPermission(): Boolean {
        val fineGranted = ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseGranted = ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        return fineGranted || coarseGranted
    }

    private fun requestLocationPermissionAndFetch(){
        if(hasLocationPermission()){
            promptEnableLocationServicesAndFetch()
        }else{
            locationPermissionRequester.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
    }
    
    private fun promptEnableLocationServicesAndFetch(){
        if(!isLocationServicesEnabled()){
            showTurnOnLocationDialog()
            return
        }
        fetchCurrentAddress()
    }

    private fun showTurnOnLocationDialog(){
        val locationRequest = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000).build()
        val builder = LocationSettingsRequest.Builder().addLocationRequest(locationRequest)
        val client = LocationServices.getSettingsClient(requireActivity())
        val task = client.checkLocationSettings(builder.build())
        task.addOnSuccessListener { fetchCurrentAddress() }
        task.addOnFailureListener { exception ->
            if(exception is ResolvableApiException){
                try {
                    exception.startResolutionForResult(requireActivity(), 1001)
                }catch (sendEx: IntentSender.SendIntentException){
                    sendEx.printStackTrace()
                }
            }
        }
    }

    private fun isLocationServicesEnabled(): Boolean{
        val locationManager = requireContext().getSystemService(Context.LOCATION_SERVICE) as LocationManager
        return locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }

    @SuppressLint("MissingPermission")
    private fun fetchCurrentAddress(){
        fusedLocationClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null).addOnSuccessListener { location ->
            if(location == null){
                Toast.makeText(requireContext(), "Unable to fetch current location", Toast.LENGTH_SHORT).show()
                return@addOnSuccessListener
            }
            val geocoder = Geocoder(requireContext(), Locale.getDefault())
            try {
                val result  = geocoder.getFromLocation(location.latitude, location.longitude, 1)
                val address = result?.firstOrNull()?.getAddressLine(0) ?: "Lat:${location.latitude},Lng:${location.longitude}"
                cartViewModel.saveCurrentAddress(address, location.latitude, location.longitude)
            }catch (e: Exception){
                Toast.makeText(requireContext(), "Failed to get address", Toast.LENGTH_SHORT).show()
            }
        }.addOnFailureListener {
            Toast.makeText(requireContext(), "Failed to get current location", Toast.LENGTH_SHORT).show()
        }
    }

    private fun selectSaveAddress(item: SaveAddressAdapter.SavedAddressItem){
        val entity = cartViewModel.uiState.value.savedAddresses.find { it.id == item.id }
        if (entity != null) {
            cartViewModel.selectAddress(entity)
            locationBottomSheet?.dismiss()
        }
    }

    override fun onDestroyView() {
        bannerMediator?.detach()
        bannerMediator = null
        bannerPageCallback?.let { binding.productBanners.unregisterOnPageChangeCallback(it) }
        bannerPageCallback = null
        locationBottomSheet?.dismiss()
        locationBottomSheet = null
        bottomSheetBinding = null
        binding.productBanners.adapter = null
        binding.rvReviews.adapter = null
        binding.rvTopFeatures.adapter = null
        binding.rvColorVariants.adapter = null
        binding.rvVariants.adapter = null
        _binding = null
        super.onDestroyView()
    }

    private data class ProductContentState(
        val product: ProductResponse?,
        val loading: Boolean,
        val error: String?,
        val online: Boolean,
    )


}
