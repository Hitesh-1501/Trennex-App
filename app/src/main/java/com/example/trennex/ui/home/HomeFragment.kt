package com.example.trennex.ui.home

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.content.IntentSender
import android.location.Geocoder
import android.location.LocationManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.fragment.app.Fragment
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.widget.PopupWindow
import android.widget.TextView
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf
import androidx.core.view.isVisible
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.fragment.findNavController
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.viewpager2.widget.ViewPager2
import com.example.trennex.R
import com.example.trennex.analytics.AppAnalytics
import com.example.trennex.analytics.AnalyticsEvent
import com.example.trennex.analytics.AnalyticsEvents
import com.example.trennex.analytics.AnalyticsNames
import com.example.trennex.analytics.AnalyticsParams
import com.example.trennex.databinding.BottomSheetSelectLocationBinding
import com.example.trennex.databinding.DialogLocationPermissionBinding
import com.example.trennex.databinding.FragmentHomeBinding
import com.example.trennex.ui.auth.UserDetailsDialog
import com.example.trennex.ui.home.adapters.CategoryAdapter
import com.example.trennex.ui.home.adapters.HomeFragmentPagerAdapter
import com.example.trennex.ui.home.adapters.ProductAdapter
import com.example.trennex.ui.home.adapters.SaveAddressAdapter
import com.example.trennex.ui.home.model.BannerModel
import com.example.trennex.ui.home.model.CategoryModel
import com.example.trennex.ui.home.model.ProductModel
import com.example.trennex.data.model.marketing.HomeMarketing
import com.example.trennex.repository.product.ProductRepository
import com.example.trennex.viewmodel.home.HomeViewModel
import com.example.trennex.repository.user.AddressEntity
import com.example.trennex.ui.common.NetworkStatus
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
import com.google.android.material.tabs.TabLayoutMediator
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.util.Locale
import java.time.Instant

class HomeFragment : Fragment(R.layout.fragment_home) {
    private var _binding: FragmentHomeBinding? = null
    private val binding get()  = _binding!!
    private val viewModel: HomeViewModel by viewModels()
    
    private var bannerMediator: TabLayoutMediator? = null
    private var loginUserName = "Guest User"
    
    private lateinit var saveAddressAdapter: SaveAddressAdapter
    
    private var bannerJob: Job? = null
    private var countdownJob: Job? = null
    private val catalogRepository = ProductRepository()
    private var bannerPageCallbacks: ViewPager2.OnPageChangeCallback? = null
    
    private var bottomSheetBinding: BottomSheetSelectLocationBinding? = null
    private var locationBottomSheet: BottomSheetDialog? = null
    private var addressTransitionSheet: BottomSheetDialog? = null
    private var locationPermissionDialog: AlertDialog? = null
    private lateinit var fusedLocationClient: FusedLocationProviderClient
    private var hasShownLocationPermissionPrompt = false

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

    override fun onCreateView(
        inflater: LayoutInflater, container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View? {
        _binding = FragmentHomeBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(requireContext())
        UserDetailsDialog.showIfNeeded(this){}
        
        setupRefreshLayout()
        observeViewModel()
    }

    private fun setupRefreshLayout() {
        binding.swipeRefreshLayout.setColorSchemeColors(ContextCompat.getColor(requireContext(), R.color.colorPrimary))
        binding.swipeRefreshLayout.setOnRefreshListener {
            viewModel.refreshData()
        }
    }

    private fun observeViewModel() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                combine(viewModel.uiState, NetworkStatus.observe(requireContext())) { state, online ->
                    state to online
                }.collect { (state, online) ->
                    val isFirstLoad = state.isLoading && state.products.isEmpty()
                    binding.homeContentScrollView.isVisible = state.products.isNotEmpty()
                    binding.swipeRefreshLayout.isRefreshing = state.isLoading && !isFirstLoad
                    when {
                        state.products.isNotEmpty() -> binding.contentStatus.hide()
                        !online -> binding.contentStatus.showOffline { viewModel.refreshData() }
                        state.isLoading -> binding.contentStatus.showLoading()
                        state.error != null -> binding.contentStatus.showError(
                            "Could not load products. Please try again."
                        ) { viewModel.refreshData() }
                        else -> binding.contentStatus.showEmpty("No products available yet")
                    }
                    
                    setupProducts(state.products)
                    setupTopDeals(if (state.marketing == null) state.topDeals else emptyList())
                    setupNewArrivals(if (state.marketing == null) state.newArrivals else emptyList())
                    setupCategories(state.categories)
                    setupBanners(state.marketing?.banners?.mapIndexed { index, banner ->
                        BannerModel(index + 1, banner.imageUrl, banner.destination.type.name,
                            banner.destination.id, banner.altText)
                    } ?: state.banners.mapIndexed { index, url -> BannerModel(index + 1, url) })
                    setupMarketingSections(state.marketing, state.marketingSections)
                    loginUserName = state.userName
                    renderSaveAddresses(state.savedAddresses, state.selectedAddress)
                    
                    if (state.selectedAddress == null && !hasLocationPermission() &&
                        !hasShownLocationPermissionPrompt) {
                        showLocationPermissionDialog()
                    }
                }
            }
        }
    }

    fun showLocationSelector() {
        if (isAdded && _binding != null) showLocationBottomSheet()
    }

    private fun showLocationPermissionDialog(){
        if (locationPermissionDialog?.isShowing == true) return
        hasShownLocationPermissionPrompt = true
        val dialogBinding = DialogLocationPermissionBinding.inflate(layoutInflater)
        val dialog = AlertDialog.Builder(requireContext())
            .setView(dialogBinding.root)
            .setCancelable(false)
            .create()
        locationPermissionDialog = dialog
        dialogBinding.enableLocationBtn.setOnClickListener {
            dialog.dismiss()
            requestLocationPermissionAndFetch()
        }
        dialogBinding.selectLocationManuallyBtn.setOnClickListener {
            dialog.dismiss()
            showLocationBottomSheet()
        }
        dialog.show()
    }

    private fun showLocationBottomSheet(){
        if (locationBottomSheet?.isShowing == true) return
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
        sheet.setOnDismissListener {
            if (locationBottomSheet === sheet) {
                locationBottomSheet = null
                bottomSheetBinding = null
            }
        }
        sheetBinding.locationSearchInput.apply {
            isFocusable = false
            isCursorVisible = false
            keyListener = null
            setOnClickListener { openPlaceSearch() }
        }
        sheetBinding.addNewAddress.setOnClickListener {
            if (findNavController().currentDestination?.id == R.id.homeFragment) {
                addressTransitionSheet = sheet
                findNavController().navigate(R.id.action_homeFragment_to_addNewAddressFragment)
                // Keep the sheet over the outgoing Home frame until the destination dialog is drawn.
                Handler(Looper.getMainLooper()).postDelayed({
                    sheet.dismiss()
                    if (addressTransitionSheet === sheet) addressTransitionSheet = null
                }, 350)
            }
        }
        saveAddressAdapter = SaveAddressAdapter(
           onItemClick = { item -> selectSaveAddress(item) },
           onMoreClick = { anchor, item -> showAddressMenu(anchor, item) }
        )
        sheetBinding.savedAddressRv.adapter =  saveAddressAdapter
        sheetBinding.savedAddressRv.layoutManager = LinearLayoutManager(requireContext())
        
        val state = viewModel.uiState.value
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
        val action = HomeFragmentDirections.actionHomeFragmentToAddNewAddressFragment(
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
            val action = HomeFragmentDirections.actionHomeFragmentToAddNewAddressFragment(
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
            val entity = viewModel.uiState.value.savedAddresses.find { it.id == item.id }
            if (entity != null) viewModel.deleteAddress(entity)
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
                viewModel.saveCurrentAddress(address, location.latitude, location.longitude)
            }catch (e: Exception){
                Toast.makeText(requireContext(), "Failed to get address", Toast.LENGTH_SHORT).show()
            }
        }.addOnFailureListener {
            Toast.makeText(requireContext(), "Failed to get current location", Toast.LENGTH_SHORT).show()
        }
    }

    private fun selectSaveAddress(item: SaveAddressAdapter.SavedAddressItem){
        val entity = viewModel.uiState.value.savedAddresses.find { it.id == item.id }
        if (entity != null) {
            viewModel.selectAddress(entity)
            locationBottomSheet?.dismiss()
        }
    }

    private var currentCategories: List<CategoryModel>? = null
    private fun setupCategories(categories: List<CategoryModel>){
        if (currentCategories == categories) return
        currentCategories = categories
        val designOrder = listOf(null, "electronics", "fashion", "mobiles", "appliances",
            "beauty", "home", "furniture", "toys-books", "sports", "top-picks")
        val orderedCategories = categories.sortedBy { category ->
            designOrder.indexOf(category.slug).takeIf { it >= 0 } ?: Int.MAX_VALUE
        }
        binding.rvCategories.apply {
            layoutManager = LinearLayoutManager(requireContext(), LinearLayoutManager.HORIZONTAL,false)
            adapter = CategoryAdapter(orderedCategories){
                AppAnalytics.get().track(AnalyticsEvent("select_category",
                    mapOf(AnalyticsParams.ITEM_CATEGORY to (it.slug ?: "all"))))
                viewModel.fetchProductsByCategory(it.slug)
            }
        }
    }

    private var currentProducts: List<ProductModel>? = null
    private fun setupProducts(list: List<ProductModel>){
        if (currentProducts == list) return
        currentProducts = list
        if (list.isNotEmpty()) AppAnalytics.get().track(AnalyticsEvents.commerce(
            AnalyticsNames.VIEW_ITEM_LIST, list.take(20).map(AnalyticsEvents::item),
            extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "home_products")))
        binding.rvProducts.apply {
            layoutManager = GridLayoutManager(requireContext(),3)
            isNestedScrollingEnabled = false
            adapter = ProductAdapter(list) {product->
                AppAnalytics.get().track(AnalyticsEvents.commerce(AnalyticsNames.SELECT_ITEM,
                    listOf(AnalyticsEvents.item(product)),
                    extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "home_products")))
                val action = HomeFragmentDirections.actionHomeFragmentToProductDetailFragment(product.id)
                findNavController().navigate(action)
            }
        }
    }

    private var currentTopDeals: List<ProductModel>? = null
    private fun setupTopDeals(list: List<ProductModel>) {
        if (currentTopDeals == list) return
        currentTopDeals = list
        if (list.isNotEmpty()) AppAnalytics.get().track(AnalyticsEvents.commerce(
            AnalyticsNames.VIEW_ITEM_LIST, list.take(20).map(AnalyticsEvents::item),
            extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "top_deals")))
        
        val hasDeals = list.isNotEmpty()
        binding.topDealsHeader.isVisible = hasDeals
        binding.rvTopDeals.isVisible = hasDeals
        
        if (!hasDeals) return
        
        binding.rvTopDeals.apply {
            layoutManager = GridLayoutManager(requireContext(), 2) // Larger items for top deals
            isNestedScrollingEnabled = false
            adapter = ProductAdapter(list) { product ->
                AppAnalytics.get().track(AnalyticsEvents.commerce(AnalyticsNames.SELECT_ITEM,
                    listOf(AnalyticsEvents.item(product)),
                    extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "top_deals")))
                val action = HomeFragmentDirections.actionHomeFragmentToProductDetailFragment(product.id)
                findNavController().navigate(action)
            }
        }
    }

    private var currentNewArrivals: List<ProductModel>? = null
    private fun setupNewArrivals(list: List<ProductModel>) {
        if (currentNewArrivals == list) return
        currentNewArrivals = list
        if (list.isNotEmpty()) AppAnalytics.get().track(AnalyticsEvents.commerce(
            AnalyticsNames.VIEW_ITEM_LIST, list.take(20).map(AnalyticsEvents::item),
            extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "new_arrivals")))
        
        val hasArrivals = list.isNotEmpty()
        binding.newArrivalsHeader.isVisible = hasArrivals
        binding.rvNewArrivals.isVisible = hasArrivals
        
        if (!hasArrivals) return
        
        binding.rvNewArrivals.apply {
            layoutManager = GridLayoutManager(requireContext(), 2) 
            isNestedScrollingEnabled = false
            adapter = ProductAdapter(list) { product ->
                AppAnalytics.get().track(AnalyticsEvents.commerce(AnalyticsNames.SELECT_ITEM,
                    listOf(AnalyticsEvents.item(product)),
                    extra = mapOf(AnalyticsParams.ITEM_LIST_ID to "new_arrivals")))
                val action = HomeFragmentDirections.actionHomeFragmentToProductDetailFragment(product.id)
                findNavController().navigate(action)
            }
        }
    }

    private var currentBanners: List<BannerModel>? = null
    @SuppressLint("ClickableViewAccessibility")
    private fun setupBanners(banners: List<BannerModel>) {
        if (currentBanners == banners) return
        currentBanners = banners
        
        stopBannerAutoScroll()
        bannerMediator?.detach()

        if(banners.isEmpty()) {
            binding.rvBanners.visibility = View.GONE
            binding.bannerIndicator.visibility = View.GONE
            return
        }
        
        binding.rvBanners.visibility = View.VISIBLE
        binding.bannerIndicator.visibility = View.VISIBLE
        
        val banner = banners.take(5)

        if(banner.size == 1){
            val adapter = HomeFragmentPagerAdapter(this, banner)
            binding.rvBanners.adapter = adapter
            binding.bannerIndicator.removeAllTabs()
            return
        }

        val bannerList = mutableListOf<BannerModel>()
        bannerList.add(banner.last())
        bannerList.addAll(banner)
        bannerList.add(banner.first())
        
        val adapter = HomeFragmentPagerAdapter(this, bannerList)
        binding.rvBanners.adapter = adapter
        binding.rvBanners.setCurrentItem(1, false)
        
        bannerMediator = TabLayoutMediator(binding.bannerIndicator, binding.rvBanners) { tab, position ->
            if (position == 0 || position == bannerList.size - 1) {
                tab.view.visibility = View.GONE
            }
        }
        bannerMediator?.attach()
        
        for (i in 0 until binding.bannerIndicator.tabCount) {
            val tab = binding.bannerIndicator.getTabAt(i)
            tab?.customView = layoutInflater.inflate(R.layout.banner_dot_tab, binding.bannerIndicator, false)
        }

        if (bannerPageCallbacks != null) {
            binding.rvBanners.unregisterOnPageChangeCallback(bannerPageCallbacks!!)
        }

        val callback = object : ViewPager2.OnPageChangeCallback() {
            override fun onPageScrollStateChanged(state: Int) {
                if (state == ViewPager2.SCROLL_STATE_IDLE) {
                    val position = binding.rvBanners.currentItem
                    if (position == 0) {
                        binding.rvBanners.setCurrentItem(bannerList.size - 2, false)
                    } else if (position == bannerList.size - 1) {
                        binding.rvBanners.setCurrentItem(1, false)
                    }
                }
            }
        }
        bannerPageCallbacks = callback
        binding.rvBanners.registerOnPageChangeCallback(callback)
        
        binding.rvBanners.getChildAt(0).setOnTouchListener { _, event ->
            when(event.action){
                MotionEvent.ACTION_DOWN -> stopBannerAutoScroll()
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> startBannerAutoScroll()
            }
            false
        }
        
        startBannerAutoScroll()
    }

    private fun startBannerAutoScroll() {
        stopBannerAutoScroll()
        bannerJob = viewLifecycleOwner.lifecycleScope.launch {
            while (true) {
                delay(3000)
                if (isAdded && _binding != null) {
                    val nextItem = binding.rvBanners.currentItem + 1
                    binding.rvBanners.setCurrentItem(nextItem, true)
                }
            }
        }
    }

    private fun stopBannerAutoScroll() {
        bannerJob?.cancel()
        bannerJob = null
    }

    private var displayedMarketing: Pair<HomeMarketing?, List<MarketingProductSection>>? = null
    private fun setupMarketingSections(marketing: HomeMarketing?, sections: List<MarketingProductSection>) {
        val value = marketing to sections
        if (displayedMarketing == value) return
        displayedMarketing = value
        countdownJob?.cancel()
        binding.marketingSections.removeAllViews()
        if (marketing == null) return
        val countdowns = mutableListOf<Pair<TextView, Instant>>()
        for (section in sections) {
            val campaign = marketing.campaigns.find { it.id == section.campaignId }
            if (campaign?.endAt != null && campaign.endAt <= marketing.serverTime) continue
            val heading = TextView(requireContext()).apply {
                text = section.title
                textSize = 16f
                setTextColor(ContextCompat.getColor(requireContext(), R.color.black))
                setPadding(24, 24, 24, 8)
                contentDescription = section.title
            }
            binding.marketingSections.addView(heading)
            val list = androidx.recyclerview.widget.RecyclerView(requireContext()).apply {
                layoutManager = GridLayoutManager(requireContext(), 2)
                isNestedScrollingEnabled = false
                adapter = ProductAdapter(section.products) { product ->
                    val action = HomeFragmentDirections.actionHomeFragmentToProductDetailFragment(product.id)
                    findNavController().navigate(action)
                }
            }
            binding.marketingSections.addView(list, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            if (section.type == "FLASH_SALES" && campaign?.endAt != null) {
                countdowns += heading to campaign.endAt
            }
        }
        if (countdowns.isNotEmpty() || marketing.campaigns.any { it.endAt != null }) {
            val offset = marketing.serverTime.toEpochMilli() - System.currentTimeMillis()
            countdownJob = viewLifecycleOwner.lifecycleScope.launch {
                viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                  while (_binding != null) {
                    val now = System.currentTimeMillis() + offset
                    var expired = marketing.campaigns.any { campaign ->
                        campaign.endAt?.toEpochMilli()?.let { it <= now } == true
                    }
                    for ((heading, end) in countdowns) {
                        val remaining = (end.toEpochMilli() - now).coerceAtLeast(0)
                        heading.text = if (remaining == 0L) {
                            expired = true
                            "Flash sale ended"
                        } else "${heading.contentDescription} · ${remaining / 3_600_000}h " +
                            "${(remaining / 60_000) % 60}m ${(remaining / 1000) % 60}s"
                    }
                    if (expired) {
                        binding.marketingSections.removeAllViews()
                        viewModel.refreshData()
                        break
                    }
                    delay(1000)
                  }
                }
            }
        }
    }

    fun openMarketingDestination(type: String, id: String) {
        if (!Regex("[A-Za-z0-9_-]{1,128}").matches(id)) return
        when (type) {
            "PRODUCT" -> viewLifecycleOwner.lifecycleScope.launch {
                val product = runCatching { catalogRepository.getActiveCatalogProductById(id) }.getOrNull()
                if (product == null || product.id < 0) {
                    Toast.makeText(requireContext(), "This product is unavailable.", Toast.LENGTH_SHORT).show()
                } else {
                    findNavController().navigate(
                        HomeFragmentDirections.actionHomeFragmentToProductDetailFragment(product.id))
                }
            }
            "CATEGORY", "BRAND", "PROMOTION" -> findNavController().navigate(
                R.id.action_homeFragment_to_marketingProductsFragment,
                bundleOf("destinationType" to type, "destinationId" to id))
        }
    }

    override fun onResume() {
        super.onResume()
        if (currentBanners?.isNotEmpty() == true) startBannerAutoScroll()
    }

    override fun onPause() {
        super.onPause()
        stopBannerAutoScroll()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        stopBannerAutoScroll()
        countdownJob?.cancel()
        countdownJob = null
        if (bannerPageCallbacks != null) {
            binding.rvBanners.unregisterOnPageChangeCallback(bannerPageCallbacks!!)
        }
        bannerPageCallbacks = null
        bannerMediator?.detach()
        bannerMediator = null
        locationPermissionDialog?.dismiss()
        locationPermissionDialog = null
        if (locationBottomSheet !== addressTransitionSheet) locationBottomSheet?.dismiss()
        locationBottomSheet = null
        bottomSheetBinding = null
        
        currentCategories = null
        currentProducts = null
        currentTopDeals = null
        currentNewArrivals = null
        currentBanners = null
        displayedMarketing = null
        
        _binding = null
    }
}
