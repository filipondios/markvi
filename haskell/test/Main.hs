module Main (main) where

import System.Exit (exitFailure)
import Test.HUnit (Counts(..), Test(..), runTestTT)
import qualified Markvi.Core.EncodingTest as EncodingTest
import qualified Markvi.Core.PathsTest as PathsTest
import qualified Markvi.Core.WikiSyntaxTest as WikiSyntaxTest

main :: IO ()
main = do
    counts <- runTestTT (TestList
        [ EncodingTest.tests
        , PathsTest.tests
        , WikiSyntaxTest.tests
        ])
    if errors counts + failures counts == 0
        then pure ()
        else exitFailure
