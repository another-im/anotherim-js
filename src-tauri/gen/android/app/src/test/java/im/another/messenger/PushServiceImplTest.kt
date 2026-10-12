package im.another.messenger

import org.junit.After
import org.junit.Test
import org.unifiedpush.android.connector.data.PushMessage

/*
 * The pushes PushServiceImpl.onMessage lets go before anything is opened:
 * one the connector could not decrypt, and any while the page is in front
 * (the live session announces its own). Both must return before PushCrypto
 * -- whose class loads the native library, absent on this JVM, so reaching
 * it here would throw.
 */
class PushServiceImplTest {
  @After fun away() {
    MainActivity.inFront = false
  }

  @Test fun aPushTheConnectorCouldNotDecryptIsDroppedUnopened() {
    MainActivity.inFront = false
    PushServiceImpl().onMessage(PushMessage(byteArrayOf(1, 2, 3), false), "default")
  }

  @Test fun inFrontAPushIsLeftToThePage() {
    MainActivity.inFront = true
    PushServiceImpl().onMessage(PushMessage("""{"jid":"alice@example.org"}""".toByteArray(), true), "default")
  }

  @Test(expected = Throwable::class)
  fun awayADecryptedPushIsOpenedWhichNeedsTheLibrary() {
    // The control for the two above: the same call that does go on to PushCrypto.
    MainActivity.inFront = false
    PushServiceImpl().onMessage(PushMessage(byteArrayOf(1), true), "default")
  }
}
