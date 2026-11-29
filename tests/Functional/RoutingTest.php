<?php

namespace App\Tests\Functional;

use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;

class RoutingTest extends WebTestCase
{
    public function testHomePageRenders(): void
    {
        $client = static::createClient();
        $client->request('GET', '/');

        $this->assertResponseIsSuccessful();
        $this->assertStringContainsString('<title>lux-tx</title>', $client->getResponse()->getContent());
    }

    public function testHomePagePointsBrowsersAtTheMercureHub(): void
    {
        $client = static::createClient();
        $client->request('GET', '/');

        $this->assertStringContainsString('data-mercure-hub="/.well-known/mercure"', $client->getResponse()->getContent());
    }

    public function testSubscribingIsLeftToTheMercureHub(): void
    {
        $client = static::createClient();
        $client->request('GET', '/api/transmit?id=abc123');

        $this->assertResponseStatusCodeSame(405);
    }

    public function testPublishGoesToTheHub(): void
    {
        $client = static::createClient();
        $client->request('POST', '/api/transmit?id=abc123', [], [], [], json_encode(['text' => 'hello']));

        $this->assertResponseIsSuccessful();
        $hub = static::getContainer()->get('mercure.hub.default');
        $this->assertSame(['transmit/abc123'], $hub->updates[0]->getTopics());
    }

    public function testPublishWithoutIdReturns400(): void
    {
        $client = static::createClient();
        $client->request('POST', '/api/transmit');

        $this->assertResponseStatusCodeSame(400);
        $this->assertSame(['error' => 'missing id'], json_decode($client->getResponse()->getContent(), true));
    }

    public function testPublishWithMissingTextReturns400(): void
    {
        $client = static::createClient();
        $client->request('POST', '/api/transmit?id=abc123');

        $this->assertResponseStatusCodeSame(400);
        $this->assertSame(['error' => 'invalid text'], json_decode($client->getResponse()->getContent(), true));
    }

    public function testTransmitRouteRejectsUnsupportedMethod(): void
    {
        $client = static::createClient();
        $client->request('PUT', '/api/transmit?id=abc123');

        $this->assertResponseStatusCodeSame(405);
    }
}
