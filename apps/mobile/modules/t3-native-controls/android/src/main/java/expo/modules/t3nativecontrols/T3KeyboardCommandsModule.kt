package expo.modules.t3nativecontrols

import android.content.Context
import android.view.KeyEvent
import android.view.Window
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONArray

private data class CustomShortcutBinding(
  val command: String,
  val key: String,
  val meta: Boolean,
  val ctrl: Boolean,
  val alt: Boolean,
  val shift: Boolean,
  val mod: Boolean,
)

class T3KeyboardCommandsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3KeyboardCommands")

    View(T3KeyboardCommandsView::class) {
      Prop("enabledCommands") { view: T3KeyboardCommandsView, commands: List<String> ->
        view.enabledCommands = commands.toSet()
      }
      Prop("customBindingsJson") { view: T3KeyboardCommandsView, json: String ->
        view.setCustomBindingsJson(json)
      }
      Prop("captureNextKey") { view: T3KeyboardCommandsView, active: Boolean ->
        view.captureNextKey = active
      }
      Events("onCommand", "onCapturedShortcut")
    }
  }
}

class T3KeyboardCommandsView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  private val onCommand by EventDispatcher()
  private val onCapturedShortcut by EventDispatcher()
  var enabledCommands = emptySet<String>()
  var captureNextKey = false
  private var customBindings: Map<String, CustomShortcutBinding> = emptyMap()
  private val jumpModifier = JumpModifierTracker { held ->
    if (captureNextKey) return@JumpModifierTracker false
    if (held && !enabledCommands.contains("thread.jump.1")) return@JumpModifierTracker false
    onCommand(mapOf("command" to if (held) "threadJumpHold" else "threadJumpRelease"))
    true
  }

  private var keyCapture: KeyCaptureCallback? = null

  fun setCustomBindingsJson(json: String) {
    val parsed = mutableMapOf<String, CustomShortcutBinding>()
    runCatching {
      val array = JSONArray(json)
      for (i in 0 until array.length()) {
        val obj = array.optJSONObject(i) ?: continue
        val command = obj.optString("command")
        if (command.isEmpty()) continue
        val rawKey = obj.optString("key").lowercase()
        val normalizedKey =
          when (rawKey) {
            " " -> "space"
            "escape" -> "esc"
            else -> rawKey
          }
        parsed[command] =
          CustomShortcutBinding(
            command = command,
            key = normalizedKey,
            meta = obj.optBoolean("meta", false),
            ctrl = obj.optBoolean("ctrl", false),
            alt = obj.optBoolean("alt", false),
            shift = obj.optBoolean("shift", false),
            mod = obj.optBoolean("mod", false),
          )
      }
    }
    customBindings = parsed
  }

  // Keys reach views only along the focus path, and often nothing is focused, so capture them
  // where the activity's window receives them.
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    installKeyCapture()
  }

  override fun onDetachedFromWindow() {
    captureNextKey = false
    keyCapture?.let { capture ->
      capture.detach()
      val window = appContext.currentActivity?.window
      if (window?.callback === capture) window.callback = capture.base
    }
    keyCapture = null
    super.onDetachedFromWindow()
  }

  // The activity can still be unknown at attach, and other code may swap the window callback, so
  // this runs again whenever the window gains focus.
  private fun installKeyCapture() {
    val window = appContext.currentActivity?.window
    val current = window?.callback
    if (window == null || current == null || current === keyCapture) return
    keyCapture?.detach()
    keyCapture = KeyCaptureCallback(current, ::handleKeyEvent).also { window.callback = it }
  }

  private fun handleKeyEvent(event: KeyEvent): Boolean {
    if (captureNextKey) {
      if (event.keyCode in MODIFIER_KEYCODES) return false
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
        val shortcut = canonicalShortcut(event)
        if (shortcut != null) {
          onCapturedShortcut(mapOf("shortcut" to shortcut))
          return true
        }
      }
      return event.action == KeyEvent.ACTION_UP || event.action == KeyEvent.ACTION_DOWN
    }
    jumpModifier.onKeyEvent(event)
    val command = commandFor(event)?.takeIf { enabledCommands.contains(it) } ?: return false
    onCommand(mapOf("command" to command))
    return true
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) installKeyCapture()
    // A release while another window has focus never arrives.
    if (!hasWindowFocus) jumpModifier.release()
  }

  private fun activeEditTextHasNonEmptyText(): Boolean {
    val edit = appContext.currentActivity?.currentFocus as? EditText ?: return false
    return !edit.text.isNullOrEmpty()
  }

  private fun matchesCustomBinding(event: KeyEvent, binding: CustomShortcutBinding): Boolean {
    if (binding.key.isEmpty()) return false
    val keyToken = keyTokenFor(event) ?: return false
    if (keyToken != binding.key) return false
    val expectsCtrl = binding.ctrl || binding.mod
    val expectsMeta = binding.meta
    val primaryMatches =
      if (binding.mod && !binding.ctrl && !binding.meta) {
        event.isCtrlPressed || event.isMetaPressed
      } else {
        event.isCtrlPressed == expectsCtrl && event.isMetaPressed == expectsMeta
      }
    if (!primaryMatches) return false
    return event.isAltPressed == binding.alt && event.isShiftPressed == binding.shift
  }

  private fun commandFor(event: KeyEvent): String? {
    val pressed = event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0
    if (!pressed) return null
    for ((command, binding) in customBindings) {
      if (!enabledCommands.contains(command)) continue
      if (matchesCustomBinding(event, binding)) {
        if (command in NON_EMPTY_TEXT_GUARDED_COMMANDS && activeEditTextHasNonEmptyText()) {
          return null
        }
        if (
          command.startsWith("captain.open.") &&
          !binding.mod &&
          !binding.meta &&
          !binding.ctrl &&
          !binding.alt &&
          appContext.currentActivity?.currentFocus is EditText
        ) {
          return null
        }
        return command
      }
    }
    val primaryMod = event.isCtrlPressed || event.isMetaPressed
    val defaultCommand =
      if (!primaryMod) {
        plainCommandFor(event)
      } else {
        modifiedCommandFor(event)
      }
    if (defaultCommand != null && customBindings.containsKey(defaultCommand)) {
      return null
    }
    return defaultCommand
  }

  private fun plainCommandFor(event: KeyEvent): String? {
    val noModifiers = !event.isAltPressed && !event.isShiftPressed
    if (!noModifiers) return null
    if (
      event.keyCode == KeyEvent.KEYCODE_ESCAPE &&
      !enabledCommands.contains("paletteDismiss") &&
      enabledCommands.contains("exitFullscreenComposer")
    ) {
      return "exitFullscreenComposer"
    }
    PALETTE_PLAIN_COMMANDS[event.keyCode]?.let { return it }
    val outsideEditor = appContext.currentActivity?.currentFocus !is EditText
    return if (outsideEditor) PLAIN_COMMANDS[event.keyCode] else null
  }

  private fun modifiedCommandFor(event: KeyEvent): String? =
    when {
      event.isAltPressed && !event.isShiftPressed ->
        CTRL_ALT_COMMANDS[event.keyCode]
      event.isAltPressed -> null
      event.isShiftPressed -> CTRL_SHIFT_COMMANDS[event.keyCode]
      event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 ->
        "thread.jump.${event.keyCode - KeyEvent.KEYCODE_1 + 1}"
      else ->
        CTRL_COMMANDS[event.keyCode]?.takeUnless {
          it in NON_EMPTY_TEXT_GUARDED_COMMANDS && activeEditTextHasNonEmptyText()
        }
    }

  private companion object {
    val MODIFIER_KEYCODES =
      setOf(
        KeyEvent.KEYCODE_CTRL_LEFT,
        KeyEvent.KEYCODE_CTRL_RIGHT,
        KeyEvent.KEYCODE_META_LEFT,
        KeyEvent.KEYCODE_META_RIGHT,
        KeyEvent.KEYCODE_SHIFT_LEFT,
        KeyEvent.KEYCODE_SHIFT_RIGHT,
        KeyEvent.KEYCODE_ALT_LEFT,
        KeyEvent.KEYCODE_ALT_RIGHT,
        KeyEvent.KEYCODE_CAPS_LOCK,
      )
    val NON_EMPTY_TEXT_GUARDED_COMMANDS = setOf("previousMessage", "nextMessage")
    val PLAIN_COMMANDS =
      mapOf(
        KeyEvent.KEYCODE_DPAD_LEFT to "previousImage",
        KeyEvent.KEYCODE_DPAD_RIGHT to "nextImage"
      )
    val PALETTE_PLAIN_COMMANDS =
      mapOf(
        KeyEvent.KEYCODE_DPAD_DOWN to "paletteNext",
        KeyEvent.KEYCODE_DPAD_UP to "palettePrevious",
        KeyEvent.KEYCODE_ENTER to "paletteSubmit",
        KeyEvent.KEYCODE_NUMPAD_ENTER to "paletteSubmit",
        KeyEvent.KEYCODE_ESCAPE to "paletteDismiss"
      )
    val CTRL_SHIFT_COMMANDS =
      mapOf(
        KeyEvent.KEYCODE_N to "newWindow",
        KeyEvent.KEYCODE_C to "copyThreadReference",
        KeyEvent.KEYCODE_H to "cycleHost",
        KeyEvent.KEYCODE_U to "jumpToLastRead"
      )
    val CTRL_ALT_COMMANDS =
      mapOf(
        KeyEvent.KEYCODE_X to "toggleFullscreenComposer",
        KeyEvent.KEYCODE_F to "toggleCaptainThreads",
        KeyEvent.KEYCODE_L to "toggleTandemListen",
        KeyEvent.KEYCODE_DPAD_UP to "returnToOrigin",
        KeyEvent.KEYCODE_DPAD_DOWN to "scrollToEnd"
      )
    val CTRL_COMMANDS =
      mapOf(
        KeyEvent.KEYCODE_K to "commandPalette",
        KeyEvent.KEYCODE_DPAD_UP to "previousMessage",
        KeyEvent.KEYCODE_DPAD_DOWN to "nextMessage"
      )

    fun keyTokenFor(event: KeyEvent): String? =
      when (event.keyCode) {
        KeyEvent.KEYCODE_ESCAPE -> "esc"
        KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "enter"
        KeyEvent.KEYCODE_TAB -> "tab"
        KeyEvent.KEYCODE_SPACE -> "space"
        KeyEvent.KEYCODE_DEL -> "backspace"
        KeyEvent.KEYCODE_FORWARD_DEL -> "delete"
        KeyEvent.KEYCODE_DPAD_UP -> "arrowup"
        KeyEvent.KEYCODE_DPAD_DOWN -> "arrowdown"
        KeyEvent.KEYCODE_DPAD_LEFT -> "arrowleft"
        KeyEvent.KEYCODE_DPAD_RIGHT -> "arrowright"
        KeyEvent.KEYCODE_MOVE_HOME -> "home"
        KeyEvent.KEYCODE_MOVE_END -> "end"
        KeyEvent.KEYCODE_PAGE_UP -> "pageup"
        KeyEvent.KEYCODE_PAGE_DOWN -> "pagedown"
        KeyEvent.KEYCODE_LEFT_BRACKET -> "["
        KeyEvent.KEYCODE_RIGHT_BRACKET -> "]"
        KeyEvent.KEYCODE_BACKSLASH -> "\\"
        KeyEvent.KEYCODE_SEMICOLON -> ";"
        KeyEvent.KEYCODE_APOSTROPHE -> "'"
        KeyEvent.KEYCODE_COMMA -> ","
        KeyEvent.KEYCODE_PERIOD -> "."
        KeyEvent.KEYCODE_SLASH -> "/"
        KeyEvent.KEYCODE_MINUS -> "-"
        KeyEvent.KEYCODE_EQUALS -> "="
        KeyEvent.KEYCODE_GRAVE -> "`"
        in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z ->
          ('a' + (event.keyCode - KeyEvent.KEYCODE_A)).toString()
        in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 ->
          ('0' + (event.keyCode - KeyEvent.KEYCODE_0)).toString()
        in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 ->
          "f${event.keyCode - KeyEvent.KEYCODE_F1 + 1}"
        else -> null
      }

    fun canonicalShortcut(event: KeyEvent): String? {
      val token = keyTokenFor(event) ?: return null
      val parts = mutableListOf<String>()
      if (event.isCtrlPressed) parts.add("mod")
      if (event.isMetaPressed) parts.add("meta")
      if (event.isAltPressed) parts.add("alt")
      if (event.isShiftPressed) parts.add("shift")
      parts.add(token)
      return parts.joinToString("+")
    }
  }
}

/**
 * Tracks Ctrl held on its own, for the thread jump hints. [report] returns whether it reported a
 * hold, so a release is only reported after one.
 */
class JumpModifierTracker(private val report: (held: Boolean) -> Boolean) {
  private var reported = false

  fun onKeyEvent(event: KeyEvent) {
    val down = event.action == KeyEvent.ACTION_DOWN
    val ctrlKey = isCtrlKey(event.keyCode)
    val ctrlAlone = isCtrlAlone(event, ctrlKey)
    when {
      down && ctrlKey && ctrlAlone -> {
        if (!reported) reported = report(true)
      }
      // A digit keeps the hints for the next jump; any other key makes this another shortcut.
      down && ctrlAlone && event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> {}
      down || ctrlKey -> release()
    }
  }

  private fun isCtrlKey(keyCode: Int) =
    keyCode == KeyEvent.KEYCODE_CTRL_LEFT || keyCode == KeyEvent.KEYCODE_CTRL_RIGHT

  // The Ctrl key's own press may not carry the Ctrl meta state yet.
  private fun isCtrlAlone(event: KeyEvent, ctrlKey: Boolean) =
    (event.isCtrlPressed || ctrlKey) &&
      !event.isShiftPressed &&
      !event.isAltPressed &&
      !event.isMetaPressed

  fun release() {
    if (!reported) return
    reported = false
    report(false)
  }
}

/** Hands each key to [onKey] first, then to the window callback it wraps. */
class KeyCaptureCallback(
  val base: Window.Callback,
  onKey: (KeyEvent) -> Boolean
) : Window.Callback by base {
  private var onKey: ((KeyEvent) -> Boolean)? = onKey

  // Another callback may have wrapped this one, so a detached view stops capturing in place.
  fun detach() {
    onKey = null
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    onKey?.invoke(event) == true || base.dispatchKeyEvent(event)
}
