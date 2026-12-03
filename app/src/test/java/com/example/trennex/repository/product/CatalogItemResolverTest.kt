package com.example.trennex.repository.product

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CatalogItemResolverTest {
    @Test fun customerSelectionRequiresActiveParentAndVariant() {
        assertTrue(catalogSelectionAllowed("ACTIVE", true))
        assertFalse(catalogSelectionAllowed("ACTIVE", false))
        assertFalse(catalogSelectionAllowed("DRAFT", true))
        assertFalse(catalogSelectionAllowed("ARCHIVED", true))
        assertFalse(catalogSelectionAllowed(null, true))
    }
}
