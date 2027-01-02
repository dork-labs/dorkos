/**
 * The words for the computer DorkOS runs on, read from the live config.
 *
 * @module entities/config/lib/use-computer-words
 */
import { useConfig } from '../model/use-config';
import { computerWords, type ComputerWords } from './computer-words';

/**
 * Read what to call the computer DorkOS runs on.
 *
 * Unlike {@link useLocalCaller}, an unknown answer never reads as local: before
 * the config lands this says "your computer".
 */
export function useComputerWords(): ComputerWords {
  const { data } = useConfig();
  return computerWords({
    platform: data?.platform,
    isLocalCaller: data?.isLocalCaller,
    serverRole: data?.serverRole,
  });
}
