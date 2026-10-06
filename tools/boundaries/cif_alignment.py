"""Bounded compatibility fix for FunASR1.4.14 Paraformer CIF argument order.

Predictor returns (embeds, count, alphas, peaks). The installed inference passes
(peaks, alphas) to a function declared (alphas, peaks). Verify that exact call
before changing it. Keep upstream/site-packages and old cached results intact.
"""
import ast
import inspect
import textwrap

VERSION = 'paraformer-cif-argument-order-v1'

def install(module, toolkit_version, collect_comparison=False):
    if toolkit_version != '1.4.14':
        raise ValueError('Unverified FunASR CIF compatibility version')
    original = module.ts_prediction_lfr6_standard
    if list(inspect.signature(original).parameters)[:2] != ['us_alphas', 'us_peaks']:
        raise ValueError('Unverified CIF timestamp signature')
    tree = ast.parse(textwrap.dedent(inspect.getsource(module.Paraformer.inference)))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == 'ts_prediction_lfr6_standard']
    if len(calls) != 1 or len(calls[0].args) < 2 or [getattr(n, 'id', None) for n in calls[0].args[:2]] != ['timestamp_pre_peak_index', 'timestamp_alphas']:
        raise ValueError('Unverified Paraformer CIF call site')
    observations = []
    def corrected(peaks, alphas, tokens, **kwargs):
        # The upstream fallback rescales alphas in place. Do not mutate model
        # predictor outputs used elsewhere, or reuse peaks as pseudo-weights.
        weights, fires = alphas.detach().clone(), peaks.detach().clone()
        result = original(weights, fires, tokens, **kwargs)
        observation = {'policy': VERSION, 'frames': int(peaks.shape[-1]),
            'rawPeakCount': int((peaks >= 1.0-1e-4).sum().item()),
            'alphaThresholdCount': int((alphas >= 1.0-1e-4).sum().item()),
            'alphaSum': float(alphas.sum().item()), 'decodedTokens': len(tokens),
            'zeroWeightFrames': int((alphas == 0).sum().item()),
            'upsampleRate': kwargs.get('upsample_rate', 3),
            'vadOffsetMilliseconds': kwargs.get('vad_offset', 0)}
        if collect_comparison:
            wrong = original(peaks.detach().clone(), alphas.detach().clone(), list(tokens), **kwargs)
            observation.update(tokens=list(tokens), wrongTimestampMilliseconds=wrong[1], correctedTimestampMilliseconds=result[1])
        observations.append(observation)
        return result
    module.ts_prediction_lfr6_standard = corrected
    return observations
