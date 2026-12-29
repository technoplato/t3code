package com.margelo.nitro.app.t3uikit

import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridDraggableMediaView
private constructor(
  override val nativeState: ViewState,
) : HybridDraggableMediaViewSpec(), NativeView, ViewOperations by nativeState {
  override var url: String = ""
  override var resolverId: String = ""
  override var dragTarget: String = ""
  override var fileName: String = ""
  override var mimeType: String = ""
  override var dragEnabled: Boolean = true
  override var dragCornerRadius: Double = 10.0

  init {
    nativeState.bind(this)
  }

  companion object : HybridDraggableMediaViewSpec.Companion {
    override fun constructor(): HybridDraggableMediaView {
      val host = NitroViewGroup(AndroidHost.context)
      return HybridDraggableMediaView(ViewState(host))
    }
  }
}
