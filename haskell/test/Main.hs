module Main (main) where

import System.Exit (exitFailure)
import Test.HUnit (Counts(..), Test(..), runTestTT)
import qualified Markvi.Core.PathsTest as PathsTest

main :: IO ()
main = do
    counts <- runTestTT (TestList [PathsTest.tests])
    if errors counts + failures counts == 0
        then pure ()
        else exitFailure
