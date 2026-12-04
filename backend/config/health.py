import logging

from django.db import DatabaseError, connection
from django.http import HttpResponseNotAllowed, JsonResponse
from django.views.decorators.http import require_GET


logger = logging.getLogger('accounts')

HEALTH_CHECK_PATH = '/health/'


def _health_response():
    try:
        connection.ensure_connection()
    except DatabaseError:
        logger.exception('Health check could not reach the database.')
        return JsonResponse({'status': 'error', 'database': 'unavailable'}, status=503)
    return JsonResponse({'status': 'ok'})


class HealthCheckMiddleware:
    """
    Answer load balancer / container health checks before any other middleware.

    AWS health checks call the container over plain HTTP using its private IP
    as the Host header. SecurityMiddleware would redirect that to HTTPS (301)
    and ALLOWED_HOSTS validation would reject the IP (400), so the target would
    be marked unhealthy. This endpoint returns no sensitive data, so it is safe
    to serve without those checks.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path_info == HEALTH_CHECK_PATH:
            if request.method not in ('GET', 'HEAD'):
                return HttpResponseNotAllowed(['GET', 'HEAD'])
            return _health_response()
        return self.get_response(request)


@require_GET
def health_check(_request):
    return _health_response()
