package com.example.trennex.viewmodel.order

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.trennex.repository.user.UserRepository
import com.example.trennex.ui.profile.model.OrderTracking
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface TrackingState {
    data object Loading : TrackingState
    data class Ready(val tracking: OrderTracking) : TrackingState
    data object Error : TrackingState
}

class OrderTrackingViewModel : ViewModel() {
    private val repository = UserRepository()
    private val _state = MutableStateFlow<TrackingState>(TrackingState.Loading)
    val state: StateFlow<TrackingState> = _state.asStateFlow()
    private var request: Job? = null

    fun refresh(orderId: String) {
        request?.cancel()
        _state.value = TrackingState.Loading
        request = viewModelScope.launch {
            try {
                _state.value = TrackingState.Ready(repository.getOrderTracking(orderId))
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                _state.value = TrackingState.Error
            }
        }
    }
}
